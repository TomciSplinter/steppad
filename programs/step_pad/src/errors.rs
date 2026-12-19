use anchor_lang::prelude::*;

#[error_code]
pub enum PadError {
    #[msg("Only the admin can do this")]
    Unauthorized,
    #[msg("Fee is above the hard cap")]
    FeeTooHigh,
    #[msg("Invalid price or timing parameters")]
    InvalidParams,
    #[msg("Paused: no new launches or buys; refunds stay open")]
    Paused,
    #[msg("Name, symbol or URI is too long or empty")]
    InvalidMetadata,
    #[msg("Buy is below the minimum size")]
    BuyTooSmall,
    #[msg("Sale is not open for buys")]
    NotActive,
    #[msg("Sale has ended")]
    DeadlinePassed,
    #[msg("Slippage: fewer tokens than the minimum requested")]
    SlippageExceeded,
    #[msg("Refunds open only after a sale ends without selling out")]
    RefundClosed,
    #[msg("Sale has not sold out")]
    NotGraduated,
    #[msg("Sale has not been moved to a pool yet")]
    NotMigrated,
    #[msg("Pool account does not match the configured pool program")]
    InvalidPoolAccount,
    #[msg("Escrow is too small to fund a pool")]
    EscrowTooSmall,
    #[msg("Math overflow")]
    MathOverflow,
}
