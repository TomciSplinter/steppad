//! Raydium CPMM pool creation, called when a launch graduates.
//!
//! The CPI is built by hand (no dependency on Raydium's crate) so this
//! program does not have to track Raydium's Anchor version.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
};

/// Anchor discriminator of Raydium's `initialize` instruction:
/// sha256("global:initialize")[..8].
pub const INITIALIZE_DISCRIMINATOR: [u8; 8] = [175, 175, 109, 31, 13, 152, 155, 237];

pub const POOL_SEED: &[u8] = b"pool";

/// The only pool program `migrate` will ever call. Pinned in code so that no
/// admin key can point graduated escrows at a different program.
#[cfg(not(feature = "devnet"))]
pub const RAYDIUM_CPMM_ID: Pubkey = pubkey!("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
#[cfg(feature = "devnet")]
pub const RAYDIUM_CPMM_ID: Pubkey = pubkey!("DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb");

/// Byte offset of `create_pool_fee` inside Raydium's AmmConfig account:
/// 8 (discriminator) + bump (1) + disable_create_pool (1) + index (2)
/// + trade, protocol and fund fee rates (3 * 8).
const AMM_CONFIG_CREATE_POOL_FEE_OFFSET: usize = 36;

pub fn read_create_pool_fee(amm_config: &AccountInfo) -> Option<u64> {
    let data = amm_config.try_borrow_data().ok()?;
    let bytes = data.get(AMM_CONFIG_CREATE_POOL_FEE_OFFSET..AMM_CONFIG_CREATE_POOL_FEE_OFFSET + 8)?;
    Some(u64::from_le_bytes(bytes.try_into().ok()?))
}

/// Token balance of an SPL token account (classic or Token-2022).
pub fn token_amount(token_account: &AccountInfo) -> Option<u64> {
    let data = token_account.try_borrow_data().ok()?;
    Some(u64::from_le_bytes(data.get(64..72)?.try_into().ok()?))
}

pub struct InitializePool<'a, 'info> {
    pub pool_program: &'a AccountInfo<'info>,
    pub creator: &'a AccountInfo<'info>,
    pub amm_config: &'a AccountInfo<'info>,
    pub authority: &'a AccountInfo<'info>,
    pub pool_state: &'a AccountInfo<'info>,
    pub token_0_mint: &'a AccountInfo<'info>,
    pub token_1_mint: &'a AccountInfo<'info>,
    pub lp_mint: &'a AccountInfo<'info>,
    pub creator_token_0: &'a AccountInfo<'info>,
    pub creator_token_1: &'a AccountInfo<'info>,
    pub creator_lp_token: &'a AccountInfo<'info>,
    pub token_0_vault: &'a AccountInfo<'info>,
    pub token_1_vault: &'a AccountInfo<'info>,
    pub create_pool_fee: &'a AccountInfo<'info>,
    pub observation_state: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
    pub token_0_program: &'a AccountInfo<'info>,
    pub token_1_program: &'a AccountInfo<'info>,
    pub associated_token_program: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub rent: &'a AccountInfo<'info>,
}

#[inline(never)]
pub fn initialize_pool(
    a: InitializePool,
    init_amount_0: u64,
    init_amount_1: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    let mut data = Vec::with_capacity(32);
    data.extend_from_slice(&INITIALIZE_DISCRIMINATOR);
    data.extend_from_slice(&init_amount_0.to_le_bytes());
    data.extend_from_slice(&init_amount_1.to_le_bytes());
    data.extend_from_slice(&0u64.to_le_bytes()); // open_time: trading opens at once

    let accounts = vec![
        AccountMeta::new(a.creator.key(), true),
        AccountMeta::new_readonly(a.amm_config.key(), false),
        AccountMeta::new_readonly(a.authority.key(), false),
        AccountMeta::new(a.pool_state.key(), false),
        AccountMeta::new_readonly(a.token_0_mint.key(), false),
        AccountMeta::new_readonly(a.token_1_mint.key(), false),
        AccountMeta::new(a.lp_mint.key(), false),
        AccountMeta::new(a.creator_token_0.key(), false),
        AccountMeta::new(a.creator_token_1.key(), false),
        AccountMeta::new(a.creator_lp_token.key(), false),
        AccountMeta::new(a.token_0_vault.key(), false),
        AccountMeta::new(a.token_1_vault.key(), false),
        AccountMeta::new(a.create_pool_fee.key(), false),
        AccountMeta::new(a.observation_state.key(), false),
        AccountMeta::new_readonly(a.token_program.key(), false),
        AccountMeta::new_readonly(a.token_0_program.key(), false),
        AccountMeta::new_readonly(a.token_1_program.key(), false),
        AccountMeta::new_readonly(a.associated_token_program.key(), false),
        AccountMeta::new_readonly(a.system_program.key(), false),
        AccountMeta::new_readonly(a.rent.key(), false),
    ];
    let ix = Instruction { program_id: a.pool_program.key(), accounts, data };
    invoke_signed(
        &ix,
        &[
            a.creator.clone(),
            a.amm_config.clone(),
            a.authority.clone(),
            a.pool_state.clone(),
            a.token_0_mint.clone(),
            a.token_1_mint.clone(),
            a.lp_mint.clone(),
            a.creator_token_0.clone(),
            a.creator_token_1.clone(),
            a.creator_lp_token.clone(),
            a.token_0_vault.clone(),
            a.token_1_vault.clone(),
            a.create_pool_fee.clone(),
            a.observation_state.clone(),
            a.token_program.clone(),
            a.token_0_program.clone(),
            a.token_1_program.clone(),
            a.associated_token_program.clone(),
            a.system_program.clone(),
            a.rent.clone(),
            a.pool_program.clone(),
        ],
        signer_seeds,
    )?;
    Ok(())
}
