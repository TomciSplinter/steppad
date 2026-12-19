//! End-to-end tests. They run the compiled program inside LiteSVM, so build
//! it first:  cargo build-sbf --manifest-path programs/step_pad/Cargo.toml

use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use litesvm::LiteSVM;
use step_pad::state::{Config, Launch, LaunchStatus, PoolSettings, Position, Terms};
use solana_sdk::{
    account::Account,
    clock::Clock,
    compute_budget::ComputeBudgetInstruction,
    instruction::{AccountMeta, Instruction},
    pubkey,
    pubkey::Pubkey,
    signature::{read_keypair_file, Keypair, Signer},
    system_program, sysvar,
    transaction::Transaction,
};

const SOL: u64 = 1_000_000_000;
const TOKEN: Pubkey = anchor_spl::token::ID;
const TOKEN_2022: Pubkey = anchor_spl::token_2022::ID;
const ATA_PROGRAM: Pubkey = anchor_spl::associated_token::ID;
const WSOL: Pubkey = pubkey!("So11111111111111111111111111111111111111112");

// Raydium CPMM, built from github.com/raydium-io/raydium-cp-swap with its
// `localnet` feature so the tests can create an AmmConfig.
const RAYDIUM: Pubkey = pubkey!("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
const RAYDIUM_FEE_RECEIVER: Pubkey = pubkey!("DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8");
const RAYDIUM_CREATE_POOL_FEE: u64 = 150_000_000;
const POOL_RENT_RESERVE: u64 = 60_000_000;

fn anchor_disc(name: &str) -> [u8; 8] {
    solana_sdk::hash::hash(format!("global:{name}").as_bytes()).to_bytes()[..8]
        .try_into()
        .unwrap()
}

fn raydium_pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &RAYDIUM).0
}

struct PoolKeys {
    amm_config: Pubkey,
    authority: Pubkey,
    pool: Pubkey,
    lp_mint: Pubkey,
    vault_mint: Pubkey,
    vault_wsol: Pubkey,
    observation: Pubkey,
}

fn pool_keys(mint: &Pubkey) -> PoolKeys {
    let amm_config = raydium_pda(&[b"amm_config", &0u16.to_be_bytes()]);
    let (m0, m1) = if *mint < WSOL { (*mint, WSOL) } else { (WSOL, *mint) };
    let pool = raydium_pda(&[b"pool", amm_config.as_ref(), m0.as_ref(), m1.as_ref()]);
    PoolKeys {
        amm_config,
        authority: raydium_pda(&[b"vault_and_lp_mint_auth_seed"]),
        pool,
        lp_mint: raydium_pda(&[b"pool_lp_mint", pool.as_ref()]),
        vault_mint: raydium_pda(&[b"pool_vault", pool.as_ref(), mint.as_ref()]),
        vault_wsol: raydium_pda(&[b"pool_vault", pool.as_ref(), WSOL.as_ref()]),
        observation: raydium_pda(&[b"observation", pool.as_ref()]),
    }
}

const DAY: i64 = 24 * 3600;
const START: u64 = 400_000; // lamports per 1,000 tokens
const FLOOR: u64 = 4_000;

fn terms() -> Terms {
    Terms {
        failed_refund_fee_bps: 100,
        graduation_fee_bps: 200,
        creation_fee_lamports: SOL / 50,
        duration_secs: DAY,
        step_secs: 600,
        migration_grace_secs: DAY,
        total_supply: 1_000_000_000_000_000,
        sale_supply: 500_000_000_000_000,
        start_price: START,
        floor_price: FLOOR,
    }
}

/// Price after `secs` into the sale, per the schedule in `terms()`.
fn price_after(secs: i64) -> u64 {
    step_pad::auction::price_at(START, FLOOR, DAY, 600, secs).unwrap()
}

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    fee_recipient: Pubkey,
    config: Pubkey,
}

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &step_pad::ID).0
}

fn launch_pda(mint: &Pubkey) -> Pubkey {
    pda(&[b"launch", mint.as_ref()])
}

fn escrow_pda(launch: &Pubkey) -> Pubkey {
    pda(&[b"escrow", launch.as_ref()])
}

fn classic_ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    get_associated_token_address_with_program_id(owner, mint, &TOKEN)
}

fn position_pda(launch: &Pubkey, owner: &Pubkey) -> Pubkey {
    pda(&[b"position", launch.as_ref(), owner.as_ref()])
}

fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    get_associated_token_address_with_program_id(owner, mint, &TOKEN_2022)
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        let so = concat!(env!("CARGO_MANIFEST_DIR"), "/../target/deploy/step_pad.so");
        svm.add_program_from_file(step_pad::ID, so)
            .expect("build the program first: cargo build-sbf");
        let admin = Keypair::new();
        let fee_recipient = Pubkey::new_unique();
        svm.airdrop(&admin.pubkey(), 10 * SOL).unwrap();
        // The fee wallet must already exist (hold rent) to receive small fees.
        svm.airdrop(&fee_recipient, SOL).unwrap();
        let config = pda(&[b"config"]);
        let mut env = Env { svm, admin, fee_recipient, config };
        env.setup_raydium();
        let ix = Instruction {
            program_id: step_pad::ID,
            accounts: step_pad::accounts::InitializeConfig {
                admin: env.admin.pubkey(),
                config,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: step_pad::instruction::InitializeConfig {
                terms: terms(),
                fee_recipient,
                pool: PoolSettings {
                    program: RAYDIUM,
                    amm_config: raydium_pda(&[b"amm_config", &0u16.to_be_bytes()]),
                    rent_reserve_lamports: POOL_RENT_RESERVE,
                },
            }
            .data(),
        };
        let admin = env.admin.insecure_clone();
        env.send(ix, &[&admin]).unwrap();
        env
    }

    /// Load Raydium's pool program and the accounts it expects on mainnet:
    /// a fee-tier config, its pool-creation fee receiver, and the WSOL mint.
    fn setup_raydium(&mut self) {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures");
        self.svm
            .add_program_from_file(RAYDIUM, format!("{dir}/raydium_cp_swap_localnet.so"))
            .unwrap();
        let rent = |svm: &LiteSVM, len: usize| svm.minimum_balance_for_rent_exemption(len);

        // WSOL mint: no authority, 9 decimals, initialized.
        let mut mint = vec![0u8; 82];
        mint[44] = 9;
        mint[45] = 1;
        let lamports = rent(&self.svm, 82);
        self.svm
            .set_account(WSOL, Account { lamports, data: mint, owner: TOKEN, executable: false, rent_epoch: 0 })
            .unwrap();

        // Raydium's fee receiver: a wrapped-SOL token account.
        let reserve = rent(&self.svm, 165);
        let mut acc = vec![0u8; 165];
        acc[0..32].copy_from_slice(WSOL.as_ref());
        acc[32..64].copy_from_slice(Pubkey::new_unique().as_ref());
        acc[108] = 1; // state: initialized
        acc[109..113].copy_from_slice(&1u32.to_le_bytes()); // is_native: Some
        acc[113..121].copy_from_slice(&reserve.to_le_bytes());
        self.svm
            .set_account(
                RAYDIUM_FEE_RECEIVER,
                Account { lamports: reserve, data: acc, owner: TOKEN, executable: false, rent_epoch: 0 },
            )
            .unwrap();

        // Fee tier 0: 0.25% trade fee, 0.15 SOL to create a pool (mainnet values).
        let ray_admin = read_keypair_file(format!("{dir}/raydium-localnet-admin.json")).unwrap();
        self.svm.airdrop(&ray_admin.pubkey(), SOL).unwrap();
        let mut data = anchor_disc("create_amm_config").to_vec();
        data.extend_from_slice(&0u16.to_le_bytes());
        for v in [2_500u64, 120_000, 40_000, RAYDIUM_CREATE_POOL_FEE, 0] {
            data.extend_from_slice(&v.to_le_bytes());
        }
        let ix = Instruction {
            program_id: RAYDIUM,
            accounts: vec![
                AccountMeta::new(ray_admin.pubkey(), true),
                AccountMeta::new(raydium_pda(&[b"amm_config", &0u16.to_be_bytes()]), false),
                AccountMeta::new_readonly(system_program::ID, false),
            ],
            data,
        };
        self.send(ix, &[&ray_admin]).unwrap();
    }

    fn send(&mut self, ix: Instruction, signers: &[&Keypair]) -> Result<(), String> {
        self.svm.expire_blockhash();
        let budget = ComputeBudgetInstruction::set_compute_unit_limit(600_000);
        let tx = Transaction::new_signed_with_payer(
            &[budget, ix],
            Some(&signers[0].pubkey()),
            signers,
            self.svm.latest_blockhash(),
        );
        self.svm
            .send_transaction(tx)
            .map(|m| {
                if m.logs.iter().any(|l| l.contains("Instruction: Migrate")) {
                    println!("migrate used {} compute units", m.compute_units_consumed);
                }
            })
            .map_err(|e| format!("{:?} {}", e.err, e.meta.logs.join("\n")))
    }

    fn user(&mut self, sol: u64) -> Keypair {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), sol * SOL).unwrap();
        kp
    }

    fn warp(&mut self, secs: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp += secs;
        self.svm.set_sysvar(&clock);
    }

    fn lamports(&self, key: &Pubkey) -> u64 {
        self.svm.get_account(key).map(|a| a.lamports).unwrap_or(0)
    }

    fn exists(&self, key: &Pubkey) -> bool {
        self.svm.get_account(key).map(|a| a.lamports > 0).unwrap_or(false)
    }

    fn launch(&self, launch: &Pubkey) -> Launch {
        let acc = self.svm.get_account(launch).unwrap();
        Launch::try_deserialize(&mut &acc.data[..]).unwrap()
    }

    fn position(&self, launch: &Pubkey, owner: &Pubkey) -> Position {
        let acc = self.svm.get_account(&position_pda(launch, owner)).unwrap();
        Position::try_deserialize(&mut &acc.data[..]).unwrap()
    }

    fn token_balance(&self, token_account: &Pubkey) -> u64 {
        let acc = self.svm.get_account(token_account).unwrap();
        u64::from_le_bytes(acc.data[64..72].try_into().unwrap())
    }

    /// Lamports held for buyers: escrow balance above its own rent.
    fn escrow_lamports(&self, launch: &Pubkey) -> u64 {
        self.lamports(&escrow_pda(launch)) - self.svm.minimum_balance_for_rent_exemption(0)
    }

    fn create_launch(&mut self, creator: &Keypair) -> (Pubkey, Pubkey) {
        let mint = Keypair::new();
        let launch = launch_pda(&mint.pubkey());
        let ix = Instruction {
            program_id: step_pad::ID,
            accounts: step_pad::accounts::CreateLaunch {
                creator: creator.pubkey(),
                config: self.config,
                fee_recipient: self.fee_recipient,
                mint: mint.pubkey(),
                launch,
                escrow: escrow_pda(&launch),
                vault: ata(&escrow_pda(&launch), &mint.pubkey()),
                token_program: TOKEN_2022,
                associated_token_program: ATA_PROGRAM,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: step_pad::instruction::CreateLaunch {
                name: "Step Cat".into(),
                symbol: "STEP".into(),
                uri: "https://example.com/step.json".into(),
            }
            .data(),
        };
        self.send(ix, &[creator, &mint]).unwrap();
        (launch, mint.pubkey())
    }

    fn buy(&mut self, launch: &Pubkey, buyer: &Keypair, sol_in: u64) -> Result<(), String> {
        let ix = Instruction {
            program_id: step_pad::ID,
            accounts: step_pad::accounts::Buy {
                buyer: buyer.pubkey(),
                config: self.config,
                launch: *launch,
                escrow: escrow_pda(launch),
                position: position_pda(launch, &buyer.pubkey()),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: step_pad::instruction::Buy { sol_in, min_tokens_out: 0 }.data(),
        };
        self.send(ix, &[buyer])
    }

    fn refund(&mut self, launch: &Pubkey, caller: &Keypair, owner: &Pubkey) -> Result<(), String> {
        let ix = Instruction {
            program_id: step_pad::ID,
            accounts: step_pad::accounts::Refund {
                caller: caller.pubkey(),
                owner: *owner,
                config: self.config,
                fee_recipient: self.fee_recipient,
                launch: *launch,
                escrow: escrow_pda(launch),
                position: position_pda(launch, owner),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: step_pad::instruction::Refund {}.data(),
        };
        self.send(ix, &[caller])
    }

    fn migrate(&mut self, launch: &Pubkey, mint: &Pubkey, payer: &Keypair) -> Result<(), String> {
        let k = pool_keys(mint);
        self.migrate_with(launch, mint, payer, k.pool)
    }

    fn migrate_with(&mut self, launch: &Pubkey, mint: &Pubkey, payer: &Keypair, pool_state: Pubkey) -> Result<(), String> {
        let k = pool_keys(mint);
        let escrow = escrow_pda(launch);
        let ix = Instruction {
            program_id: step_pad::ID,
            accounts: step_pad::accounts::Migrate {
                payer: payer.pubkey(),
                config: self.config,
                fee_recipient: self.fee_recipient,
                launch: *launch,
                escrow,
                mint: *mint,
                wsol_mint: WSOL,
                vault: ata(&escrow, mint),
                escrow_wsol: classic_ata(&escrow, &WSOL),
                pool_program: RAYDIUM,
                amm_config: k.amm_config,
                pool_authority: k.authority,
                pool_state,
                lp_mint: k.lp_mint,
                escrow_lp: classic_ata(&escrow, &k.lp_mint),
                pool_vault_mint: k.vault_mint,
                pool_vault_wsol: k.vault_wsol,
                create_pool_fee: RAYDIUM_FEE_RECEIVER,
                observation_state: k.observation,
                token_program: TOKEN,
                token_2022_program: TOKEN_2022,
                associated_token_program: ATA_PROGRAM,
                system_program: system_program::ID,
                rent: sysvar::rent::ID,
            }
            .to_account_metas(None),
            data: step_pad::instruction::Migrate {}.data(),
        };
        self.send(ix, &[payer])
    }

    /// Swap on the Raydium pool: proves the pool is live and tradable.
    fn swap(&mut self, mint: &Pubkey, user: &Keypair, sell_tokens: u64) -> Result<(), String> {
        let k = pool_keys(mint);
        let user_wsol = classic_ata(&user.pubkey(), &WSOL);
        let create_wsol = Instruction {
            program_id: ATA_PROGRAM,
            accounts: vec![
                AccountMeta::new(user.pubkey(), true),
                AccountMeta::new(user_wsol, false),
                AccountMeta::new_readonly(user.pubkey(), false),
                AccountMeta::new_readonly(WSOL, false),
                AccountMeta::new_readonly(system_program::ID, false),
                AccountMeta::new_readonly(TOKEN, false),
            ],
            data: vec![1], // CreateIdempotent
        };
        self.send(create_wsol, &[user])?;
        let mut data = anchor_disc("swap_base_input").to_vec();
        data.extend_from_slice(&sell_tokens.to_le_bytes());
        data.extend_from_slice(&1u64.to_le_bytes());
        let ix = Instruction {
            program_id: RAYDIUM,
            accounts: vec![
                AccountMeta::new(user.pubkey(), true),
                AccountMeta::new_readonly(k.authority, false),
                AccountMeta::new_readonly(k.amm_config, false),
                AccountMeta::new(k.pool, false),
                AccountMeta::new(ata(&user.pubkey(), mint), false),
                AccountMeta::new(user_wsol, false),
                AccountMeta::new(k.vault_mint, false),
                AccountMeta::new(k.vault_wsol, false),
                AccountMeta::new_readonly(TOKEN_2022, false),
                AccountMeta::new_readonly(TOKEN, false),
                AccountMeta::new_readonly(*mint, false),
                AccountMeta::new_readonly(WSOL, false),
                AccountMeta::new(k.observation, false),
            ],
            data,
        };
        self.send(ix, &[user])
    }

    fn claim(&mut self, launch: &Pubkey, mint: &Pubkey, payer: &Keypair, owner: &Pubkey) -> Result<(), String> {
        let ix = Instruction {
            program_id: step_pad::ID,
            accounts: step_pad::accounts::ClaimTokens {
                payer: payer.pubkey(),
                owner: *owner,
                launch: *launch,
                escrow: escrow_pda(launch),
                mint: *mint,
                vault: ata(&escrow_pda(launch), mint),
                owner_token: ata(owner, mint),
                position: position_pda(launch, owner),
                token_program: TOKEN_2022,
                associated_token_program: ATA_PROGRAM,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: step_pad::instruction::ClaimTokens {}.data(),
        };
        self.send(ix, &[payer])
    }

    fn update_config(&mut self, signer: &Keypair, update: step_pad::ConfigUpdate) -> Result<(), String> {
        let ix = Instruction {
            program_id: step_pad::ID,
            accounts: step_pad::accounts::UpdateConfig {
                admin: signer.pubkey(),
                config: self.config,
            }
            .to_account_metas(None),
            data: step_pad::instruction::UpdateConfig { update }.data(),
        };
        self.send(ix, &[signer])
    }
}

fn assert_err(res: Result<(), String>, needle: &str) {
    let err = res.expect_err(&format!("expected failure containing {needle}"));
    assert!(err.contains(needle), "expected {needle}, got: {err}");
}

#[test]
fn create_launch_mints_fixed_supply_with_metadata() {
    let mut env = Env::new();
    let creator = env.user(5);
    let fee_before = env.lamports(&env.fee_recipient);
    let (launch, mint) = env.create_launch(&creator);

    assert_eq!(env.lamports(&env.fee_recipient) - fee_before, SOL / 50);
    assert_eq!(env.token_balance(&ata(&escrow_pda(&launch), &mint)), terms().total_supply);

    let mint_acc = env.svm.get_account(&mint).unwrap();
    // Mint authority is gone (COption tag = 0) and supply is the full total.
    assert_eq!(&mint_acc.data[0..4], &[0, 0, 0, 0]);
    assert_eq!(u64::from_le_bytes(mint_acc.data[36..44].try_into().unwrap()), terms().total_supply);
    // No freeze authority.
    assert_eq!(&mint_acc.data[46..50], &[0, 0, 0, 0]);
    let has = |s: &str| mint_acc.data.windows(s.len()).any(|w| w == s.as_bytes());
    assert!(has("Step Cat") && has("STEP") && has("https://example.com/step.json"));

    let l = env.launch(&launch);
    assert_eq!(l.status, LaunchStatus::Active);
    assert_eq!(l.creator, creator.pubkey());
    assert_eq!(l.deadline - l.created_at, DAY);
    assert_eq!(l.clearing_price, 0);
}

#[test]
fn price_steps_down_on_schedule() {
    let mut env = Env::new();
    let creator = env.user(5);
    let (launch, _mint) = env.create_launch(&creator);
    let (a, b, c) = (env.user(10), env.user(10), env.user(10));

    // At the open: 1 SOL buys 1e9 * 1e9 / 400,000 base units = 2.5M tokens.
    env.buy(&launch, &a, SOL).unwrap();
    assert_eq!(env.position(&launch, &a.pubkey()).tokens, 2_500_000_000_000);

    // Inside the first step the price has not moved.
    env.warp(599);
    env.buy(&launch, &b, SOL).unwrap();
    assert_eq!(env.position(&launch, &b.pubkey()).tokens, 2_500_000_000_000);

    // Halfway through the day the price is about half: same SOL, ~2x tokens.
    env.warp(DAY / 2 - 599);
    env.buy(&launch, &c, SOL).unwrap();
    let p = price_after(DAY / 2);
    assert_eq!(p, 202_000);
    assert_eq!(env.position(&launch, &c.pubkey()).tokens as u128, SOL as u128 * 1_000_000_000 / p as u128);
}

#[test]
fn failed_sale_refunds_everyone() {
    let mut env = Env::new();
    let creator = env.user(5);
    let (launch, _mint) = env.create_launch(&creator);
    let (a, b, c) = (env.user(10), env.user(10), env.user(10));

    env.buy(&launch, &a, SOL).unwrap();
    env.buy(&launch, &b, 2 * SOL).unwrap();
    env.warp(3 * 3600);
    env.buy(&launch, &c, 3 * SOL).unwrap();
    assert_eq!(env.launch(&launch).sol_escrowed, 6 * SOL);
    assert_eq!(env.escrow_lamports(&launch), 6 * SOL);

    // Nobody can get out while the sale runs, not even the owner.
    assert_err(env.refund(&launch, &b, &b.pubkey()), "RefundClosed");

    // The sale ends without selling out.
    env.warp(DAY);
    assert_err(env.buy(&launch, &b, SOL), "DeadlinePassed");

    // A bot (not the owners) pushes the refunds through. 1% failed-sale fee.
    let bot = env.user(1);
    let rent = env.lamports(&position_pda(&launch, &a.pubkey()));
    let fee_before = env.lamports(&env.fee_recipient);
    let before = [a.pubkey(), b.pubkey(), c.pubkey()].map(|k| env.lamports(&k));
    for k in [a.pubkey(), b.pubkey(), c.pubkey()] {
        env.refund(&launch, &bot, &k).unwrap();
    }
    assert_eq!(env.lamports(&a.pubkey()), before[0] + SOL * 99 / 100 + rent);
    assert_eq!(env.lamports(&b.pubkey()), before[1] + 2 * SOL * 99 / 100 + rent);
    assert_eq!(env.lamports(&c.pubkey()), before[2] + 3 * SOL * 99 / 100 + rent);
    assert_eq!(env.lamports(&env.fee_recipient) - fee_before, 6 * SOL / 100);

    // Escrow is empty to the lamport and nobody is owed anything.
    assert_eq!(env.escrow_lamports(&launch), 0);
    let l = env.launch(&launch);
    assert_eq!((l.sol_escrowed, l.tokens_sold), (0, 0));
    assert!(env.refund(&launch, &bot, &a.pubkey()).is_err());
}

#[test]
fn buy_limits() {
    let mut env = Env::new();
    let creator = env.user(5);
    let (launch, _mint) = env.create_launch(&creator);
    let a = env.user(10);
    assert_err(env.buy(&launch, &a, 999_999), "BuyTooSmall");

    // Slippage guard.
    let ix = Instruction {
        program_id: step_pad::ID,
        accounts: step_pad::accounts::Buy {
            buyer: a.pubkey(),
            config: env.config,
            launch,
            escrow: escrow_pda(&launch),
            position: position_pda(&launch, &a.pubkey()),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: step_pad::instruction::Buy { sol_in: SOL, min_tokens_out: u64::MAX }.data(),
    };
    assert_err(env.send(ix, &[&a]), "SlippageExceeded");

    // Repeat buys at the same price add up exactly.
    env.buy(&launch, &a, SOL).unwrap();
    let first = env.position(&launch, &a.pubkey()).tokens;
    env.buy(&launch, &a, SOL).unwrap();
    let p = env.position(&launch, &a.pubkey());
    assert_eq!(p.sol_paid, 2 * SOL);
    assert_eq!(p.tokens, 2 * first);
}

#[test]
fn sell_out_clears_one_price_for_everyone() {
    let mut env = Env::new();
    let creator = env.user(5);
    let (launch, mint) = env.create_launch(&creator);
    let (a, b) = (env.user(200), env.user(200));
    let t = terms();

    // A buys at the open price.
    env.buy(&launch, &a, 10 * SOL).unwrap();
    let ta = env.position(&launch, &a.pubkey()).tokens;
    assert_eq!(ta, 25_000_000_000_000);

    // Twelve hours later B offers 200 SOL; only the rest of the sale at the
    // current price is charged, and the sale sells out.
    env.warp(DAY / 2);
    let clearing = price_after(DAY / 2);
    let b_before = env.lamports(&b.pubkey());
    env.buy(&launch, &b, 200 * SOL).unwrap();
    let l = env.launch(&launch);
    assert_eq!(l.status, LaunchStatus::Graduated);
    assert_eq!(l.clearing_price, clearing);
    assert_eq!(l.tokens_sold, t.sale_supply);
    let b_paid = env.position(&launch, &b.pubkey()).sol_paid;
    assert_eq!(b_paid, 95_950_000_000); // 475M tokens at 202,000 per 1,000
    assert!(b_before - env.lamports(&b.pubkey()) < b_paid + SOL / 100);
    assert_eq!(env.escrow_lamports(&launch), 10 * SOL + b_paid);

    // Sold out: no more buys, no refunds, no claims until the pool exists.
    assert_err(env.buy(&launch, &a, SOL), "NotActive");
    assert_err(env.refund(&launch, &a, &a.pubkey()), "RefundClosed");
    assert_err(env.claim(&launch, &mint, &a, &a.pubkey()), "NotMigrated");

    // A caller cannot point the migration at a pool of their choosing.
    let bot = env.user(1);
    assert_err(env.migrate_with(&launch, &mint, &bot, Keypair::new().pubkey()), "InvalidPoolAccount");

    let k = pool_keys(&mint);
    let bot_before = env.lamports(&bot.pubkey());
    let fee_before = env.lamports(&env.fee_recipient);
    let ray_fee_before = env.lamports(&RAYDIUM_FEE_RECEIVER);
    env.migrate(&launch, &mint, &bot).unwrap();

    // The raise is the whole sale at the clearing price: 101 SOL.
    let raised = 101 * SOL;
    let grad_fee = raised * 2 / 100;
    let pool_sol = raised - grad_fee - RAYDIUM_CREATE_POOL_FEE - POOL_RENT_RESERVE;
    let pool_tokens = (pool_sol as u128 * 1_000_000_000 / clearing as u128) as u64;
    assert_eq!(env.token_balance(&k.vault_wsol), pool_sol);
    assert_eq!(env.token_balance(&k.vault_mint), pool_tokens);
    // Reserved tokens the pool did not need were burned.
    let mint_acc = env.svm.get_account(&mint).unwrap();
    let supply = u64::from_le_bytes(mint_acc.data[36..44].try_into().unwrap());
    assert_eq!(supply, t.sale_supply + pool_tokens);
    // LP supply is zero: liquidity can never be pulled.
    let lp_mint = env.svm.get_account(&k.lp_mint).unwrap();
    assert_eq!(u64::from_le_bytes(lp_mint.data[36..44].try_into().unwrap()), 0);
    assert_eq!(env.lamports(&RAYDIUM_FEE_RECEIVER) - ray_fee_before, RAYDIUM_CREATE_POOL_FEE);
    let platform_take = env.lamports(&env.fee_recipient) - fee_before;
    assert!(platform_take >= grad_fee && platform_take < grad_fee + POOL_RENT_RESERVE);
    // The escrow keeps exactly A's overpayment: 10 SOL paid, 5.05 SOL owed.
    let a_back = 10 * SOL - 5_050_000_000;
    assert_eq!(env.escrow_lamports(&launch), a_back);
    assert_eq!(env.launch(&launch).sol_escrowed, a_back);
    assert_eq!(bot_before - env.lamports(&bot.pubkey()), 5_000);

    let after = env.launch(&launch);
    assert_eq!(after.status, LaunchStatus::Migrated);
    assert_eq!(after.pool, k.pool);
    assert!(env.migrate(&launch, &mint, &bot).is_err());

    // Claims: a bot delivers A's tokens plus A's overpayment; B claims too.
    let rent = env.lamports(&position_pda(&launch, &a.pubkey()));
    let a_before = env.lamports(&a.pubkey());
    env.claim(&launch, &mint, &bot, &a.pubkey()).unwrap();
    assert_eq!(env.lamports(&a.pubkey()), a_before + a_back + rent);
    env.claim(&launch, &mint, &b, &b.pubkey()).unwrap();
    assert_eq!(env.token_balance(&ata(&a.pubkey(), &mint)), ta);
    assert_eq!(env.token_balance(&ata(&b.pubkey(), &mint)), t.sale_supply - ta);
    assert_eq!(env.token_balance(&ata(&escrow_pda(&launch), &mint)), 0);
    assert_eq!(env.escrow_lamports(&launch), 0);
    assert!(env.claim(&launch, &mint, &a, &a.pubkey()).is_err());

    // A and B paid the same price per token.
    let cost = |tok: u64| tok as u128 * clearing as u128 / 1_000_000_000;
    assert_eq!(10 * SOL as u128 - a_back as u128, cost(ta));
    assert_eq!(b_paid as u128, cost(t.sale_supply - ta));

    // The pool trades at about the clearing price: 1M tokens ~ 0.202 SOL.
    env.warp(5);
    env.swap(&mint, &a, 1_000_000_000_000).unwrap();
    let got = env.token_balance(&classic_ata(&a.pubkey(), &WSOL));
    assert!(got > SOL * 195 / 1000 && got < SOL * 202 / 1000, "got {got}");
}

#[test]
fn stalled_migration_reopens_full_refunds() {
    let mut env = Env::new();
    let creator = env.user(5);
    let (launch, mint) = env.create_launch(&creator);
    let (a, b) = (env.user(300), env.user(300));
    env.buy(&launch, &a, 40 * SOL).unwrap();
    env.buy(&launch, &b, 250 * SOL).unwrap();
    assert_eq!(env.launch(&launch).status, LaunchStatus::Graduated);

    // No pool gets created inside the grace period.
    env.warp(DAY + 1);
    let bot = env.user(1);
    assert_err(env.migrate(&launch, &mint, &bot), "DeadlinePassed");

    // Full refunds, no fee.
    let fee_before = env.lamports(&env.fee_recipient);
    let a_before = env.lamports(&a.pubkey());
    let rent = env.lamports(&position_pda(&launch, &a.pubkey()));
    env.refund(&launch, &bot, &a.pubkey()).unwrap();
    env.refund(&launch, &bot, &b.pubkey()).unwrap();
    assert_eq!(env.lamports(&a.pubkey()), a_before + 40 * SOL + rent);
    assert_eq!(env.lamports(&env.fee_recipient), fee_before);
    assert_eq!(env.escrow_lamports(&launch), 0);
}

#[test]
fn config_is_capped_and_terms_are_locked_per_launch() {
    let mut env = Env::new();
    let creator = env.user(5);
    let (launch, _mint) = env.create_launch(&creator);
    let admin = env.admin.insecure_clone();
    let rando = env.user(1);

    assert_err(
        env.update_config(&rando, step_pad::ConfigUpdate { paused: Some(true), ..Default::default() }),
        "Unauthorized",
    );
    for bad in [
        Terms { failed_refund_fee_bps: 1_001, ..terms() },
        Terms { floor_price: START, ..terms() },
        Terms { floor_price: 0, ..terms() },
        Terms { step_secs: 0, ..terms() },
        Terms { step_secs: DAY + 1, ..terms() },
        Terms { sale_supply: terms().total_supply, ..terms() },
    ] {
        assert_err(
            env.update_config(&admin, step_pad::ConfigUpdate { terms: Some(bad), ..Default::default() }),
            "InvalidParams",
        );
    }

    // A legal change applies to new launches but not to the live one.
    let pricier = Terms { failed_refund_fee_bps: 1_000, ..terms() };
    env.update_config(&admin, step_pad::ConfigUpdate { terms: Some(pricier), ..Default::default() })
        .unwrap();
    let cfg = Config::try_deserialize(&mut &env.svm.get_account(&env.config).unwrap().data[..]).unwrap();
    assert_eq!(cfg.terms.failed_refund_fee_bps, 1_000);
    assert_eq!(env.launch(&launch).terms, terms());

    let a = env.user(10);
    env.buy(&launch, &a, SOL).unwrap();

    // Pause stops new launches and buys.
    env.update_config(&admin, step_pad::ConfigUpdate { paused: Some(true), ..Default::default() })
        .unwrap();
    let mint = Keypair::new();
    let l2 = launch_pda(&mint.pubkey());
    let ix = Instruction {
        program_id: step_pad::ID,
        accounts: step_pad::accounts::CreateLaunch {
            creator: creator.pubkey(),
            config: env.config,
            fee_recipient: env.fee_recipient,
            mint: mint.pubkey(),
            launch: l2,
            escrow: escrow_pda(&l2),
            vault: ata(&escrow_pda(&l2), &mint.pubkey()),
            token_program: TOKEN_2022,
            associated_token_program: ATA_PROGRAM,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: step_pad::instruction::CreateLaunch { name: "x".into(), symbol: "x".into(), uri: "".into() }.data(),
    };
    assert_err(env.send(ix, &[&creator, &mint]), "Paused");
    let b = env.user(10);
    assert_err(env.buy(&launch, &b, SOL), "Paused");

    // Refunds stay open while paused, at the launch's own (old) 1% fee.
    env.warp(DAY);
    let before = env.lamports(&a.pubkey());
    let rent = env.lamports(&position_pda(&launch, &a.pubkey()));
    env.refund(&launch, &a, &a.pubkey()).unwrap();
    assert_eq!(env.lamports(&a.pubkey()), before + SOL * 99 / 100 + rent - 5_000);

    // The admin cannot point migrations at any program other than Raydium CPMM.
    let mut evil = cfg.pool;
    evil.program = system_program::ID;
    assert_err(
        env.update_config(&admin, step_pad::ConfigUpdate { pool: Some(evil), ..Default::default() }),
        "InvalidPoolAccount",
    );
}

/// Many wallets buy odd amounts while the price falls, until the sale sells
/// out. Then the pool is made and everyone claims. After every buy the escrow
/// holds exactly what was paid in; at the end only rounding dust is left and
/// every buyer paid the same price per token.
#[test]
fn escrow_stays_solvent_through_a_full_sale() {
    let mut env = Env::new();
    let creator = env.user(5);
    let (launch, mint) = env.create_launch(&creator);
    let users: Vec<Keypair> = (0..10).map(|_| env.user(1_000)).collect();
    let mut bought = vec![false; users.len()];

    let mut seed: u64 = 0x5eed_cafe_f00d_1234;
    let mut rng = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };

    let mut step = 0;
    while env.launch(&launch).status == LaunchStatus::Active {
        step += 1;
        assert!(step < 2_000, "never sold out");
        env.warp((rng() % 900) as i64);
        let i = (rng() % users.len() as u64) as usize;
        let amount = 1_000_000 + rng() % (4 * SOL);
        env.buy(&launch, &users[i], amount).unwrap();
        bought[i] = true;

        let l = env.launch(&launch);
        let (mut paid, mut tokens) = (0u64, 0u64);
        for (j, u) in users.iter().enumerate() {
            if bought[j] {
                let p = env.position(&launch, &u.pubkey());
                paid += p.sol_paid;
                tokens += p.tokens;
            }
        }
        assert_eq!(l.sol_escrowed, paid, "step {step}");
        assert_eq!(l.tokens_sold, tokens, "step {step}");
        assert_eq!(env.escrow_lamports(&launch), paid, "step {step}");
    }
    let clearing = env.launch(&launch).clearing_price;
    println!("sold out after {step} buys at {clearing} lamports per 1,000 tokens");

    let bot = env.user(1);
    env.migrate(&launch, &mint, &bot).unwrap();
    let positions: Vec<(Pubkey, Position)> = users
        .iter()
        .enumerate()
        .filter(|(j, _)| bought[*j])
        .map(|(_, u)| (u.pubkey(), env.position(&launch, &u.pubkey())))
        .collect();
    for (k, p) in &positions {
        let before = env.lamports(k);
        let rent = env.lamports(&position_pda(&launch, k));
        env.claim(&launch, &mint, &bot, k).unwrap();
        let back = env.lamports(k) - before - rent;
        // Kept = what this buyer's tokens cost at the clearing price.
        let kept = p.sol_paid - back;
        let fair = (p.tokens as u128 * clearing as u128).div_ceil(1_000_000_000) as u64;
        assert_eq!(kept, fair);
    }
    // Only rounding dust (under one lamport per buyer) is left in escrow.
    let left = env.escrow_lamports(&launch);
    assert_eq!(left, env.launch(&launch).sol_escrowed);
    assert!(left < positions.len() as u64, "left {left}");
}
