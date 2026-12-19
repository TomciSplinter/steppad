use anchor_lang::prelude::*;

/// Hard caps. The admin cannot set fees above these, ever.
pub const MAX_REFUND_FEE_BPS: u16 = 1_000; // 10%
pub const MAX_GRADUATION_FEE_BPS: u16 = 1_000; // 10%
pub const MAX_CREATION_FEE_LAMPORTS: u64 = 1_000_000_000; // 1 SOL
pub const MIN_BUY_LAMPORTS: u64 = 1_000_000; // 0.001 SOL
pub const MIN_DURATION_SECS: i64 = 60;
pub const MIN_STEP_SECS: i64 = 1;
/// 1,000 SOL per 1,000 tokens: far above any real launch, low enough that no
/// price times any supply can overflow 128-bit math.
pub const MAX_PRICE: u64 = 1_000_000_000_000;
pub const MAX_DURATION_SECS: i64 = 30 * 24 * 60 * 60;
pub const MAX_MIGRATION_GRACE_SECS: i64 = 7 * 24 * 60 * 60;
pub const TOKEN_DECIMALS: u8 = 6;
pub const MAX_NAME_LEN: usize = 32;
pub const MAX_SYMBOL_LEN: usize = 10;
pub const MAX_URI_LEN: usize = 200;

/// Platform settings. Every launch copies these at creation, so changing
/// them never alters the terms of a launch that is already live.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace, Debug, PartialEq)]
pub struct Terms {
    /// Fee on refunds after a sale ends without selling out.
    pub failed_refund_fee_bps: u16,
    /// Platform cut of the raise when a sale sells out.
    pub graduation_fee_bps: u16,
    /// Flat fee to create a launch.
    pub creation_fee_lamports: u64,
    /// How long the sale runs. The price reaches its floor at the end.
    pub duration_secs: i64,
    /// The price drops once every this many seconds.
    pub step_secs: i64,
    /// If a sold-out launch has no pool within this window (for example the
    /// pool program is paused), buyers can refund in full.
    pub migration_grace_secs: i64,
    /// Total token supply (base units).
    pub total_supply: u64,
    /// Tokens on sale; the rest is reserved for the pool, and whatever the
    /// pool does not need is burned.
    pub sale_supply: u64,
    /// Opening price, lamports per 1,000 tokens.
    pub start_price: u64,
    /// Lowest price, reached at the last step.
    pub floor_price: u64,
}

impl Terms {
    pub fn is_valid(&self) -> bool {
        self.failed_refund_fee_bps <= MAX_REFUND_FEE_BPS
            && self.graduation_fee_bps <= MAX_GRADUATION_FEE_BPS
            && self.creation_fee_lamports <= MAX_CREATION_FEE_LAMPORTS
            && self.duration_secs >= MIN_DURATION_SECS
            && self.duration_secs <= MAX_DURATION_SECS
            && self.step_secs >= MIN_STEP_SECS
            && self.step_secs <= self.duration_secs
            && self.migration_grace_secs > 0
            && self.migration_grace_secs <= MAX_MIGRATION_GRACE_SECS
            && self.sale_supply > 0
            && self.sale_supply < self.total_supply
            && self.floor_price > 0
            && self.start_price > self.floor_price
            && self.start_price <= MAX_PRICE
    }
}

/// Where graduated launches get their liquidity pool. These are read live at
/// migration time (not copied into launches) so the admin can react if the
/// pool program changes its config or costs.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace, Debug, PartialEq)]
pub struct PoolSettings {
    /// Raydium CPMM program id.
    pub program: Pubkey,
    /// Raydium AmmConfig account (fee tier) pools are created under.
    pub amm_config: Pubkey,
    /// Lamports held back from the pool to pay rent for the pool's accounts.
    /// Raydium's own pool-creation fee is read from `amm_config` on top.
    pub rent_reserve_lamports: u64,
}

pub const MAX_POOL_RENT_RESERVE_LAMPORTS: u64 = 500_000_000; // 0.5 SOL

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub fee_recipient: Pubkey,
    pub pool: PoolSettings,
    pub paused: bool,
    pub terms: Terms,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, InitSpace, PartialEq, Eq, Debug)]
pub enum LaunchStatus {
    /// Sale running. Buys are open; nobody can exit.
    Active,
    /// Sold out. Anyone can now trigger pool creation.
    Graduated,
    /// Pool created and its LP tokens burned. Buyers claim their tokens and
    /// the part of their payment above the clearing price.
    Migrated,
}

#[account]
#[derive(InitSpace)]
pub struct Launch {
    pub creator: Pubkey,
    pub mint: Pubkey,
    pub status: LaunchStatus,
    pub terms: Terms,
    pub created_at: i64,
    pub deadline: i64,
    pub graduated_at: i64,
    /// Price at the moment the sale sold out. Everyone pays this.
    pub clearing_price: u64,
    /// Tokens bought so far.
    pub tokens_sold: u64,
    /// Lamports the escrow owes buyers. Before the pool exists this is the
    /// sum of open positions' `sol_paid`; after, it is the sum of their
    /// unclaimed overpayments.
    pub sol_escrowed: u64,
    /// Liquidity pool address, set at migration.
    pub pool: Pubkey,
    pub bump: u8,
    pub escrow_bump: u8,
}

/// One buyer's stake in one launch.
#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,
    pub launch: Pubkey,
    /// What this buyer paid in. If the sale fails, this (minus the fee) comes
    /// back; if it sells out, everything above the clearing price comes back.
    pub sol_paid: u64,
    /// Tokens owed to this buyer once the pool exists.
    pub tokens: u64,
    pub bump: u8,
}
