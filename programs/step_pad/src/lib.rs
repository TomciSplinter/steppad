//! Step Pad
//!
//! A memecoin launchpad where the price falls until the coin sells out.
//!
//! Each launch runs a stepped Dutch auction: the price opens high and drops
//! by an equal step on a timer until it reaches a floor. Anyone can buy at
//! the current price. When the last token on sale is bought, the price at
//! that moment is the clearing price and every buyer pays it: whatever they
//! paid above it comes back when they claim. So buying first never costs
//! more than buying last, and sniping the open gains nothing.
//!
//! If the sale reaches its end without selling out, the launch is undone and
//! every buyer can take their SOL back (minus a small fee). Nobody can sell or
//! exit while the sale runs, so the escrow always covers every buyer.
//!
//! Lifecycle of a launch:
//!   Active     buys open at the falling price; after the deadline with
//!              tokens left, anyone may refund any position
//!   Graduated  sold out; anyone may call `migrate`, which creates the
//!              Raydium pool at the clearing price and burns the LP tokens;
//!              if no pool exists after the grace period, full refunds reopen
//!   Migrated   pool live; buyers claim tokens plus their overpayment
//!
//! Accounts per launch:
//!   launch   data (state, terms, counters)
//!   escrow   system-owned PDA holding the buyers' SOL; also the authority of
//!            the token vault and the creator of the pool
//!   vault    escrow's token account holding the whole supply until claimed

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::associated_token::{self, AssociatedToken};
use anchor_spl::token::{self, spl_token::native_mint, Token};
use anchor_spl::token_2022::spl_token_2022::instruction::AuthorityType;
use anchor_spl::token_2022::Token2022;
use anchor_spl::token_interface::{
    self, spl_pod::optional_keys::OptionalNonZeroPubkey, Burn, Mint, MintTo, SetAuthority,
    TokenAccount, TokenMetadataInitialize, TokenMetadataUpdateAuthority, TransferChecked,
};

pub mod auction;
pub mod errors;
pub mod pool;
pub mod state;

use errors::PadError;
use state::*;

declare_id!("9Luz8bdRhSFbzc2e7uA74FEzM5PXVTKVJb36ovQTUNKE");

#[program]
pub mod step_pad {
    use super::*;

    /// One-time platform setup. Call this in the same transaction batch as
    /// the deploy: the first caller becomes admin.
    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        terms: Terms,
        fee_recipient: Pubkey,
        pool: PoolSettings,
    ) -> Result<()> {
        require!(terms.is_valid(), PadError::InvalidParams);
        require!(
            pool.rent_reserve_lamports <= MAX_POOL_RENT_RESERVE_LAMPORTS,
            PadError::InvalidParams
        );
        require_keys_eq!(pool.program, pool::RAYDIUM_CPMM_ID, PadError::InvalidPoolAccount);
        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.admin.key();
        config.fee_recipient = fee_recipient;
        config.pool = pool;
        config.paused = false;
        config.terms = terms;
        config.bump = ctx.bumps.config;
        Ok(())
    }

    /// Admin-only. New terms apply to future launches only.
    pub fn update_config(ctx: Context<UpdateConfig>, update: ConfigUpdate) -> Result<()> {
        let config = &mut ctx.accounts.config;
        if let Some(terms) = update.terms {
            require!(terms.is_valid(), PadError::InvalidParams);
            config.terms = terms;
        }
        if let Some(v) = update.fee_recipient {
            config.fee_recipient = v;
        }
        if let Some(v) = update.pool {
            require!(
                v.rent_reserve_lamports <= MAX_POOL_RENT_RESERVE_LAMPORTS,
                PadError::InvalidParams
            );
            require_keys_eq!(v.program, pool::RAYDIUM_CPMM_ID, PadError::InvalidPoolAccount);
            config.pool = v;
        }
        if let Some(v) = update.paused {
            config.paused = v;
        }
        if let Some(v) = update.admin {
            config.admin = v;
        }
        Ok(())
    }

    /// Create a token and open its curve. The whole supply is minted to the
    /// launch vault, then the mint and metadata authorities are revoked.
    pub fn create_launch(
        ctx: Context<CreateLaunch>,
        name: String,
        symbol: String,
        uri: String,
    ) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.paused, PadError::Paused);
        require!(
            !name.is_empty()
                && name.len() <= MAX_NAME_LEN
                && !symbol.is_empty()
                && symbol.len() <= MAX_SYMBOL_LEN
                && uri.len() <= MAX_URI_LEN,
            PadError::InvalidMetadata
        );
        let terms = config.terms;
        let now = Clock::get()?.unix_timestamp;
        let mint_key = ctx.accounts.mint.key();
        let bump = [ctx.bumps.launch];
        let seeds: [&[u8]; 3] = [b"launch", mint_key.as_ref(), &bump];
        let signer: &[&[&[u8]]] = &[&seeds];

        if terms.creation_fee_lamports > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.creator.to_account_info(),
                        to: ctx.accounts.fee_recipient.to_account_info(),
                    },
                ),
                terms.creation_fee_lamports,
            )?;
        }

        // The escrow is a plain system account. Park its rent in it for good,
        // so no sequence of refunds can ever leave it below the rent floor.
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.creator.to_account_info(),
                    to: ctx.accounts.escrow.to_account_info(),
                },
            ),
            Rent::get()?
                .minimum_balance(0)
                .saturating_sub(ctx.accounts.escrow.lamports()),
        )?;

        // The token program grows the mint account to hold the metadata, so
        // it needs the extra rent up front.
        // TLV header (4) + update authority (32) + mint (32) + three length
        // prefixes (12) + empty additional-metadata vec (4).
        let metadata_len = 84 + name.len() + symbol.len() + uri.len();
        let mint_ai = ctx.accounts.mint.to_account_info();
        let needed = Rent::get()?.minimum_balance(mint_ai.data_len() + metadata_len);
        let top_up = needed.saturating_sub(mint_ai.lamports());
        if top_up > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.creator.to_account_info(),
                        to: mint_ai.clone(),
                    },
                ),
                top_up,
            )?;
        }

        token_interface::token_metadata_initialize(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TokenMetadataInitialize {
                    program_id: ctx.accounts.token_program.to_account_info(),
                    mint: mint_ai.clone(),
                    metadata: mint_ai.clone(),
                    mint_authority: ctx.accounts.launch.to_account_info(),
                    update_authority: ctx.accounts.launch.to_account_info(),
                },
                signer,
            ),
            name.clone(),
            symbol.clone(),
            uri,
        )?;

        // Make the metadata immutable.
        token_interface::token_metadata_update_authority(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TokenMetadataUpdateAuthority {
                    program_id: ctx.accounts.token_program.to_account_info(),
                    metadata: mint_ai.clone(),
                    current_authority: ctx.accounts.launch.to_account_info(),
                    new_authority: ctx.accounts.launch.to_account_info(),
                },
                signer,
            ),
            OptionalNonZeroPubkey::default(),
        )?;

        token_interface::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: mint_ai.clone(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.launch.to_account_info(),
                },
                signer,
            ),
            terms.total_supply,
        )?;

        // Fixed supply: no one can mint again.
        token_interface::set_authority(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                SetAuthority {
                    account_or_mint: mint_ai,
                    current_authority: ctx.accounts.launch.to_account_info(),
                },
                signer,
            ),
            AuthorityType::MintTokens,
            None,
        )?;

        let launch = &mut ctx.accounts.launch;
        launch.creator = ctx.accounts.creator.key();
        launch.mint = mint_key;
        launch.status = LaunchStatus::Active;
        launch.terms = terms;
        launch.created_at = now;
        launch.deadline = now
            .checked_add(terms.duration_secs)
            .ok_or(PadError::MathOverflow)?;
        launch.graduated_at = 0;
        launch.clearing_price = 0;
        launch.tokens_sold = 0;
        launch.sol_escrowed = 0;
        launch.pool = Pubkey::default();
        launch.bump = ctx.bumps.launch;
        launch.escrow_bump = ctx.bumps.escrow;

        emit!(LaunchCreated {
            launch: launch.key(),
            mint: mint_key,
            creator: launch.creator,
            name,
            symbol,
            deadline: launch.deadline,
            start_price: terms.start_price,
            floor_price: terms.floor_price,
        });
        Ok(())
    }

    /// Buy at the current price. `sol_in` is the most the buyer will spend;
    /// the buy that takes the last token is charged only what it costs.
    pub fn buy(ctx: Context<Buy>, sol_in: u64, min_tokens_out: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let launch = &mut ctx.accounts.launch;
        require!(!ctx.accounts.config.paused, PadError::Paused);
        require!(launch.status == LaunchStatus::Active, PadError::NotActive);
        require!(now < launch.deadline, PadError::DeadlinePassed);
        require!(sol_in >= MIN_BUY_LAMPORTS, PadError::BuyTooSmall);

        let t = launch.terms;
        let price = auction::price_at(
            t.start_price,
            t.floor_price,
            t.duration_secs,
            t.step_secs,
            now - launch.created_at,
        )
        .ok_or(PadError::MathOverflow)?;
        let remaining = t
            .sale_supply
            .checked_sub(launch.tokens_sold)
            .ok_or(PadError::MathOverflow)?;
        let quote = auction::quote_buy(price, remaining, sol_in).ok_or(PadError::MathOverflow)?;
        require!(
            quote.tokens_out > 0 && quote.tokens_out >= min_tokens_out,
            PadError::SlippageExceeded
        );

        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.buyer.to_account_info(),
                    to: ctx.accounts.escrow.to_account_info(),
                },
            ),
            quote.sol_cost,
        )?;

        let position = &mut ctx.accounts.position;
        if position.owner == Pubkey::default() {
            position.owner = ctx.accounts.buyer.key();
            position.launch = launch.key();
            position.bump = ctx.bumps.position;
        }
        position.sol_paid = position
            .sol_paid
            .checked_add(quote.sol_cost)
            .ok_or(PadError::MathOverflow)?;
        position.tokens = position
            .tokens
            .checked_add(quote.tokens_out)
            .ok_or(PadError::MathOverflow)?;

        launch.tokens_sold = launch
            .tokens_sold
            .checked_add(quote.tokens_out)
            .ok_or(PadError::MathOverflow)?;
        launch.sol_escrowed = launch
            .sol_escrowed
            .checked_add(quote.sol_cost)
            .ok_or(PadError::MathOverflow)?;

        emit!(Bought {
            launch: launch.key(),
            buyer: position.owner,
            sol_paid: quote.sol_cost,
            tokens: quote.tokens_out,
            price,
            tokens_sold: launch.tokens_sold,
            sol_escrowed: launch.sol_escrowed,
        });

        if quote.sells_out {
            launch.status = LaunchStatus::Graduated;
            launch.graduated_at = now;
            launch.clearing_price = price;
            emit!(Graduated {
                launch: launch.key(),
                mint: launch.mint,
                clearing_price: price,
                sol_escrowed: launch.sol_escrowed,
            });
        }
        Ok(())
    }

    /// Return a position's SOL to its owner. Anyone can trigger it; the SOL
    /// always goes to the position owner. Two cases:
    ///   - the sale ended without selling out: failed-sale fee
    ///   - sold out but no pool was created within the grace period: no fee
    pub fn refund(ctx: Context<Refund>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let launch = &mut ctx.accounts.launch;
        let position = &ctx.accounts.position;
        let terms = launch.terms;

        let fee_bps = match launch.status {
            LaunchStatus::Active if now >= launch.deadline => terms.failed_refund_fee_bps,
            LaunchStatus::Graduated
                if now >= launch.graduated_at.saturating_add(terms.migration_grace_secs) =>
            {
                0
            }
            _ => return err!(PadError::RefundClosed),
        };

        let sol_paid = position.sol_paid;
        let tokens = position.tokens;
        let fee = auction::bps_of(sol_paid, fee_bps).ok_or(PadError::MathOverflow)?;
        let payout = sol_paid - fee;

        launch.sol_escrowed = launch
            .sol_escrowed
            .checked_sub(sol_paid)
            .ok_or(PadError::MathOverflow)?;
        launch.tokens_sold = launch
            .tokens_sold
            .checked_sub(tokens)
            .ok_or(PadError::MathOverflow)?;

        let launch_key = launch.key();
        let bump = [launch.escrow_bump];
        let seeds: [&[u8]; 3] = [b"escrow", launch_key.as_ref(), &bump];
        pay_from_escrow(
            &ctx.accounts.system_program,
            &ctx.accounts.escrow,
            &ctx.accounts.owner,
            &seeds,
            payout,
        )?;
        pay_from_escrow(
            &ctx.accounts.system_program,
            &ctx.accounts.escrow,
            &ctx.accounts.fee_recipient,
            &seeds,
            fee,
        )?;

        emit!(Refunded {
            launch: launch.key(),
            owner: position.owner,
            sol_returned: payout,
            fee,
            tokens_returned: tokens,
            tokens_sold: launch.tokens_sold,
            sol_escrowed: launch.sol_escrowed,
        });
        Ok(())
    }

    /// Create the liquidity pool. Anyone can call this once a launch has
    /// graduated; every account is pinned by the program, so the caller
    /// controls nothing but the timing.
    ///
    /// In one transaction: take the raise at the clearing price, take the
    /// graduation fee from it, wrap the rest, create a Raydium CPMM pool that
    /// opens at the clearing price, burn the reserved tokens the pool did not
    /// need, and burn the LP tokens so the liquidity can never be pulled.
    /// Buyers' overpayments stay in escrow until they claim.
    pub fn migrate(ctx: Context<Migrate>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let a = ctx.accounts;
        require!(
            a.launch.status == LaunchStatus::Graduated,
            PadError::NotGraduated
        );
        require!(
            now < a
                .launch
                .graduated_at
                .saturating_add(a.launch.terms.migration_grace_secs),
            PadError::DeadlinePassed
        );

        // Token order is fixed by Raydium: the smaller mint address is token 0.
        let mint_key = a.mint.key();
        let wsol_key = a.wsol_mint.key();
        let mint_is_0 = mint_key < wsol_key;
        let (mint_0, mint_1) = if mint_is_0 {
            (mint_key, wsol_key)
        } else {
            (wsol_key, mint_key)
        };
        // Only the canonical pool address for this pair is accepted.
        let (expected_pool, _) = Pubkey::find_program_address(
            &[
                pool::POOL_SEED,
                a.amm_config.key().as_ref(),
                mint_0.as_ref(),
                mint_1.as_ref(),
            ],
            &a.pool_program.key(),
        );
        require_keys_eq!(a.pool_state.key(), expected_pool, PadError::InvalidPoolAccount);

        let create_pool_fee =
            pool::read_create_pool_fee(&a.amm_config).ok_or(PadError::InvalidPoolAccount)?;
        let terms = a.launch.terms;
        let clearing = a.launch.clearing_price;
        let raised = auction::raised(terms.sale_supply, clearing).ok_or(PadError::MathOverflow)?;
        // What the escrow keeps for buyers' overpayments.
        let owed_back = a
            .launch
            .sol_escrowed
            .checked_sub(raised)
            .ok_or(PadError::MathOverflow)?;
        let fee = auction::bps_of(raised, terms.graduation_fee_bps).ok_or(PadError::MathOverflow)?;
        let pool_sol = raised
            .checked_sub(fee)
            .and_then(|v| v.checked_sub(create_pool_fee))
            .and_then(|v| v.checked_sub(a.config.pool.rent_reserve_lamports))
            .filter(|v| *v > 0)
            .ok_or(PadError::EscrowTooSmall)?;
        let reserved = terms.total_supply - terms.sale_supply;
        let pool_tokens =
            auction::pool_tokens_at(pool_sol, clearing, reserved).ok_or(PadError::MathOverflow)?;
        require!(pool_tokens > 0, PadError::EscrowTooSmall);
        let burned = reserved - pool_tokens;

        let launch_key = a.launch.key();
        let bump = [a.launch.escrow_bump];
        let seeds: [&[u8]; 3] = [b"escrow", launch_key.as_ref(), &bump];
        let signer: &[&[&[u8]]] = &[&seeds];

        pay_from_escrow(&a.system_program, &a.escrow, &a.fee_recipient, &seeds, fee)?;

        // Wrap the pool's SOL.
        associated_token::create_idempotent(CpiContext::new_with_signer(
            a.associated_token_program.to_account_info(),
            associated_token::Create {
                payer: a.escrow.to_account_info(),
                associated_token: a.escrow_wsol.to_account_info(),
                authority: a.escrow.to_account_info(),
                mint: a.wsol_mint.to_account_info(),
                system_program: a.system_program.to_account_info(),
                token_program: a.token_program.to_account_info(),
            },
            signer,
        ))?;
        pay_from_escrow(&a.system_program, &a.escrow, &a.escrow_wsol, &seeds, pool_sol)?;
        token::sync_native(CpiContext::new(
            a.token_program.to_account_info(),
            token::SyncNative {
                account: a.escrow_wsol.to_account_info(),
            },
        ))?;

        let vault_ai = a.vault.to_account_info();
        let mint_ai = a.mint.to_account_info();
        let wsol_ai = a.wsol_mint.to_account_info();
        let escrow_wsol_ai = a.escrow_wsol.to_account_info();
        let token_2022_ai = a.token_2022_program.to_account_info();
        let token_ai = a.token_program.to_account_info();
        let pool_vault_mint_ai = a.pool_vault_mint.to_account_info();
        let pool_vault_wsol_ai = a.pool_vault_wsol.to_account_info();
        let (amount_0, amount_1) = if mint_is_0 {
            (pool_tokens, pool_sol)
        } else {
            (pool_sol, pool_tokens)
        };
        macro_rules! ordered {
            ($for_mint:expr, $for_wsol:expr) => {
                if mint_is_0 {
                    ($for_mint, $for_wsol)
                } else {
                    ($for_wsol, $for_mint)
                }
            };
        }
        let (token_0_mint, token_1_mint) = ordered!(&mint_ai, &wsol_ai);
        let (creator_token_0, creator_token_1) = ordered!(&vault_ai, &escrow_wsol_ai);
        let (token_0_vault, token_1_vault) = ordered!(&pool_vault_mint_ai, &pool_vault_wsol_ai);
        let (token_0_program, token_1_program) = ordered!(&token_2022_ai, &token_ai);
        pool::initialize_pool(
            pool::InitializePool {
                pool_program: &a.pool_program.to_account_info(),
                creator: &a.escrow.to_account_info(),
                amm_config: &a.amm_config.to_account_info(),
                authority: &a.pool_authority.to_account_info(),
                pool_state: &a.pool_state.to_account_info(),
                token_0_mint,
                token_1_mint,
                lp_mint: &a.lp_mint.to_account_info(),
                creator_token_0,
                creator_token_1,
                creator_lp_token: &a.escrow_lp.to_account_info(),
                token_0_vault,
                token_1_vault,
                create_pool_fee: &a.create_pool_fee.to_account_info(),
                observation_state: &a.observation_state.to_account_info(),
                token_program: &token_ai,
                token_0_program,
                token_1_program,
                associated_token_program: &a.associated_token_program.to_account_info(),
                system_program: &a.system_program.to_account_info(),
                rent: &a.rent.to_account_info(),
            },
            amount_0,
            amount_1,
            signer,
        )?;

        // Burn every LP token: the liquidity is locked for good.
        let lp_burned =
            pool::token_amount(&a.escrow_lp.to_account_info()).ok_or(PadError::InvalidPoolAccount)?;
        token::burn(
            CpiContext::new_with_signer(
                token_ai.clone(),
                token::Burn {
                    mint: a.lp_mint.to_account_info(),
                    from: a.escrow_lp.to_account_info(),
                    authority: a.escrow.to_account_info(),
                },
                signer,
            ),
            lp_burned,
        )?;

        // Burn the reserved tokens the pool did not need, so the pool price
        // is the clearing price and no stray supply exists.
        if burned > 0 {
            token_interface::burn(
                CpiContext::new_with_signer(
                    token_2022_ai.clone(),
                    Burn {
                        mint: mint_ai.clone(),
                        from: vault_ai.clone(),
                        authority: a.escrow.to_account_info(),
                    },
                    signer,
                ),
                burned,
            )?;
        }

        // Unwrap whatever is left and sweep the unused pool reserve to the
        // fee wallet. The escrow keeps its rent plus every buyer's refund.
        token::close_account(CpiContext::new_with_signer(
            token_ai,
            token::CloseAccount {
                account: escrow_wsol_ai,
                destination: a.escrow.to_account_info(),
                authority: a.escrow.to_account_info(),
            },
            signer,
        ))?;
        let leftover = a
            .escrow
            .lamports()
            .saturating_sub(Rent::get()?.minimum_balance(0))
            .saturating_sub(owed_back);
        pay_from_escrow(&a.system_program, &a.escrow, &a.fee_recipient, &seeds, leftover)?;

        let launch = &mut a.launch;
        launch.sol_escrowed = owed_back;
        launch.status = LaunchStatus::Migrated;
        launch.pool = expected_pool;
        emit!(Migrated {
            launch: launch_key,
            mint: mint_key,
            pool: expected_pool,
            pool_sol,
            pool_tokens,
            tokens_burned: burned,
            lp_burned,
            fee,
            clearing_price: clearing,
        });
        Ok(())
    }

    /// Deliver a buyer's tokens after migration, plus everything they paid
    /// above the clearing price. Anyone can pay to trigger it; tokens and SOL
    /// always go to the position owner.
    pub fn claim_tokens(ctx: Context<ClaimTokens>) -> Result<()> {
        let launch = &mut ctx.accounts.launch;
        require!(
            launch.status == LaunchStatus::Migrated,
            PadError::NotMigrated
        );
        let tokens = ctx.accounts.position.tokens;
        let back = auction::overpaid(ctx.accounts.position.sol_paid, tokens, launch.clearing_price)
            .ok_or(PadError::MathOverflow)?;
        launch.sol_escrowed = launch
            .sol_escrowed
            .checked_sub(back)
            .ok_or(PadError::MathOverflow)?;

        let launch_key = launch.key();
        let bump = [launch.escrow_bump];
        let seeds: [&[u8]; 3] = [b"escrow", launch_key.as_ref(), &bump];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.owner_token.to_account_info(),
                    authority: ctx.accounts.escrow.to_account_info(),
                },
                &[&seeds],
            ),
            tokens,
            TOKEN_DECIMALS,
        )?;
        pay_from_escrow(
            &ctx.accounts.system_program,
            &ctx.accounts.escrow,
            &ctx.accounts.owner,
            &seeds,
            back,
        )?;

        emit!(Claimed {
            launch: launch_key,
            owner: ctx.accounts.position.owner,
            tokens,
            sol_returned: back,
        });
        Ok(())
    }
}

/// System transfer out of a launch's escrow, signed with its seeds.
fn pay_from_escrow<'info>(
    system_program: &Program<'info, System>,
    escrow: &SystemAccount<'info>,
    to: &impl ToAccountInfo<'info>,
    escrow_seeds: &[&[u8]],
    lamports: u64,
) -> Result<()> {
    if lamports == 0 {
        return Ok(());
    }
    system_program::transfer(
        CpiContext::new_with_signer(
            system_program.to_account_info(),
            system_program::Transfer {
                from: escrow.to_account_info(),
                to: to.to_account_info(),
            },
            &[escrow_seeds],
        ),
        lamports,
    )
}

// ---------------------------------------------------------------- accounts

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + Config::INIT_SPACE,
        seeds = [b"config"],
        bump
    )]
    pub config: Account<'info, Config>,
    pub system_program: Program<'info, System>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct ConfigUpdate {
    pub terms: Option<Terms>,
    pub fee_recipient: Option<Pubkey>,
    pub pool: Option<PoolSettings>,
    pub paused: Option<bool>,
    pub admin: Option<Pubkey>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [b"config"],
        bump = config.bump,
        has_one = admin @ PadError::Unauthorized
    )]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct CreateLaunch<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = config.fee_recipient)]
    pub fee_recipient: SystemAccount<'info>,
    #[account(
        init,
        signer,
        payer = creator,
        mint::token_program = token_program,
        mint::decimals = TOKEN_DECIMALS,
        mint::authority = launch,
        extensions::metadata_pointer::authority = launch,
        extensions::metadata_pointer::metadata_address = mint,
    )]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init,
        payer = creator,
        space = 8 + Launch::INIT_SPACE,
        seeds = [b"launch", mint.key().as_ref()],
        bump
    )]
    pub launch: Box<Account<'info, Launch>>,
    #[account(mut, seeds = [b"escrow", launch.key().as_ref()], bump)]
    pub escrow: SystemAccount<'info>,
    #[account(
        init,
        payer = creator,
        associated_token::mint = mint,
        associated_token::authority = escrow,
        associated_token::token_program = token_program,
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token2022>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Buy<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"launch", launch.mint.as_ref()], bump = launch.bump)]
    pub launch: Account<'info, Launch>,
    #[account(mut, seeds = [b"escrow", launch.key().as_ref()], bump = launch.escrow_bump)]
    pub escrow: SystemAccount<'info>,
    #[account(
        init_if_needed,
        payer = buyer,
        space = 8 + Position::INIT_SPACE,
        seeds = [b"position", launch.key().as_ref(), buyer.key().as_ref()],
        bump
    )]
    pub position: Account<'info, Position>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Refund<'info> {
    /// Anyone; pays the transaction fee only.
    pub caller: Signer<'info>,
    /// CHECK: must be the position's owner; receives the refund and the
    /// position account's rent.
    #[account(mut, address = position.owner)]
    pub owner: UncheckedAccount<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, address = config.fee_recipient)]
    pub fee_recipient: SystemAccount<'info>,
    #[account(mut, seeds = [b"launch", launch.mint.as_ref()], bump = launch.bump)]
    pub launch: Account<'info, Launch>,
    #[account(mut, seeds = [b"escrow", launch.key().as_ref()], bump = launch.escrow_bump)]
    pub escrow: SystemAccount<'info>,
    #[account(
        mut,
        close = owner,
        seeds = [b"position", launch.key().as_ref(), owner.key().as_ref()],
        bump = position.bump
    )]
    pub position: Account<'info, Position>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Migrate<'info> {
    /// Pays the transaction fee only. Everything else comes from escrow.
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = config.fee_recipient)]
    pub fee_recipient: SystemAccount<'info>,
    #[account(mut, seeds = [b"launch", launch.mint.as_ref()], bump = launch.bump)]
    pub launch: Box<Account<'info, Launch>>,
    #[account(mut, seeds = [b"escrow", launch.key().as_ref()], bump = launch.escrow_bump)]
    pub escrow: SystemAccount<'info>,
    #[account(mut, address = launch.mint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = native_mint::ID)]
    pub wsol_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        associated_token::mint = mint,
        associated_token::authority = escrow,
        associated_token::token_program = token_2022_program,
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: escrow's wrapped-SOL account; address checked here, created
    /// and closed inside the instruction.
    #[account(
        mut,
        address = associated_token::get_associated_token_address(&escrow.key(), &native_mint::ID)
    )]
    pub escrow_wsol: UncheckedAccount<'info>,

    /// CHECK: must be Raydium CPMM, pinned in code (not taken from config).
    #[account(executable, address = pool::RAYDIUM_CPMM_ID @ PadError::InvalidPoolAccount)]
    pub pool_program: UncheckedAccount<'info>,
    /// CHECK: must be the configured AmmConfig, owned by the pool program.
    #[account(
        address = config.pool.amm_config @ PadError::InvalidPoolAccount,
        owner = pool_program.key() @ PadError::InvalidPoolAccount
    )]
    pub amm_config: UncheckedAccount<'info>,
    /// CHECK: validated by the pool program (its vault/LP authority PDA).
    pub pool_authority: UncheckedAccount<'info>,
    /// CHECK: checked in the handler against the canonical pool PDA.
    #[account(mut)]
    pub pool_state: UncheckedAccount<'info>,
    /// CHECK: validated by the pool program (PDA of the pool).
    #[account(mut)]
    pub lp_mint: UncheckedAccount<'info>,
    /// CHECK: escrow's LP token account; created by the pool program as the
    /// creator's associated token account, then emptied by the burn.
    #[account(mut)]
    pub escrow_lp: UncheckedAccount<'info>,
    /// CHECK: validated by the pool program (PDA of the pool).
    #[account(mut)]
    pub pool_vault_mint: UncheckedAccount<'info>,
    /// CHECK: validated by the pool program (PDA of the pool).
    #[account(mut)]
    pub pool_vault_wsol: UncheckedAccount<'info>,
    /// CHECK: validated by the pool program (its fixed fee receiver).
    #[account(mut)]
    pub create_pool_fee: UncheckedAccount<'info>,
    /// CHECK: validated by the pool program (PDA of the pool).
    #[account(mut)]
    pub observation_state: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct ClaimTokens<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: must be the position's owner; receives the tokens and the
    /// position account's rent.
    #[account(mut, address = position.owner)]
    pub owner: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"launch", launch.mint.as_ref()], bump = launch.bump)]
    pub launch: Box<Account<'info, Launch>>,
    #[account(mut, seeds = [b"escrow", launch.key().as_ref()], bump = launch.escrow_bump)]
    pub escrow: SystemAccount<'info>,
    #[account(address = launch.mint)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        associated_token::mint = mint,
        associated_token::authority = escrow,
        associated_token::token_program = token_program,
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = payer,
        associated_token::mint = mint,
        associated_token::authority = owner,
        associated_token::token_program = token_program,
    )]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        close = owner,
        seeds = [b"position", launch.key().as_ref(), owner.key().as_ref()],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
    pub token_program: Program<'info, Token2022>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

// ------------------------------------------------------------------ events

#[event]
pub struct LaunchCreated {
    pub launch: Pubkey,
    pub mint: Pubkey,
    pub creator: Pubkey,
    pub name: String,
    pub symbol: String,
    pub deadline: i64,
    pub start_price: u64,
    pub floor_price: u64,
}

#[event]
pub struct Bought {
    pub launch: Pubkey,
    pub buyer: Pubkey,
    pub sol_paid: u64,
    pub tokens: u64,
    pub price: u64,
    pub tokens_sold: u64,
    pub sol_escrowed: u64,
}

#[event]
pub struct Refunded {
    pub launch: Pubkey,
    pub owner: Pubkey,
    pub sol_returned: u64,
    pub fee: u64,
    pub tokens_returned: u64,
    pub tokens_sold: u64,
    pub sol_escrowed: u64,
}

#[event]
pub struct Graduated {
    pub launch: Pubkey,
    pub mint: Pubkey,
    pub clearing_price: u64,
    pub sol_escrowed: u64,
}

#[event]
pub struct Migrated {
    pub launch: Pubkey,
    pub mint: Pubkey,
    pub pool: Pubkey,
    pub pool_sol: u64,
    pub pool_tokens: u64,
    pub tokens_burned: u64,
    pub lp_burned: u64,
    pub fee: u64,
    pub clearing_price: u64,
}

#[event]
pub struct Claimed {
    pub launch: Pubkey,
    pub owner: Pubkey,
    pub tokens: u64,
    pub sol_returned: u64,
}
