//! Falling-price sale (a Dutch auction run in steps).
//!
//! Prices are in lamports per `PRICE_UNIT` token base units (1,000 whole
//! tokens at 6 decimals). The price starts at `start_price` and drops by an
//! equal step every `step_secs` until it reaches `floor_price` at the last
//! step. Anyone may buy at the current price. When the sale supply runs out,
//! the price at that moment becomes the clearing price, and every buyer pays
//! the clearing price for their tokens: the difference is refunded on claim.
//!
//! Every rounding below goes against the buyer and never against the escrow.

/// Base units a price is quoted for.
pub const PRICE_UNIT: u128 = 1_000_000_000;

fn ceil_div(a: u128, b: u128) -> Option<u128> {
    if b == 0 {
        return None;
    }
    Some(a / b + u128::from(a % b != 0))
}

/// Number of price drops in a sale.
pub fn total_steps(duration_secs: i64, step_secs: i64) -> Option<i64> {
    if step_secs <= 0 {
        return None;
    }
    let n = duration_secs / step_secs;
    (n >= 1).then_some(n)
}

/// The price at `elapsed` seconds into the sale.
pub fn price_at(
    start_price: u64,
    floor_price: u64,
    duration_secs: i64,
    step_secs: i64,
    elapsed: i64,
) -> Option<u64> {
    let n = total_steps(duration_secs, step_secs)?;
    let steps = (elapsed.max(0) / step_secs).min(n);
    let drop = (start_price.checked_sub(floor_price)? as u128)
        .checked_mul(steps as u128)?
        / n as u128;
    u64::try_from(start_price as u128 - drop).ok()
}

/// What `tokens` cost at `price`, rounded up.
pub fn cost_of(tokens: u64, price: u64) -> Option<u64> {
    u64::try_from(ceil_div((tokens as u128).checked_mul(price as u128)?, PRICE_UNIT)?).ok()
}

pub struct BuyQuote {
    /// Tokens the buyer receives.
    pub tokens_out: u64,
    /// Lamports charged (less than `sol_in` only on the final fill).
    pub sol_cost: u64,
    /// True if this buy takes the last token on sale.
    pub sells_out: bool,
}

pub fn quote_buy(price: u64, remaining: u64, sol_in: u64) -> Option<BuyQuote> {
    if price == 0 {
        return None;
    }
    let tokens = (sol_in as u128).checked_mul(PRICE_UNIT)? / price as u128;
    if tokens >= remaining as u128 {
        let cost = cost_of(remaining, price)?.min(sol_in);
        Some(BuyQuote { tokens_out: remaining, sol_cost: cost, sells_out: true })
    } else {
        Some(BuyQuote { tokens_out: u64::try_from(tokens).ok()?, sol_cost: sol_in, sells_out: false })
    }
}

/// What a buyer gets back after a sell-out: everything they paid above the
/// clearing price for their tokens.
pub fn overpaid(sol_paid: u64, tokens: u64, clearing_price: u64) -> Option<u64> {
    Some(sol_paid.saturating_sub(cost_of(tokens, clearing_price)?))
}

/// The SOL a sold-out sale raised at the clearing price (rounded down, so it
/// never exceeds what the escrow holds after paying every refund).
pub fn raised(sale_supply: u64, clearing_price: u64) -> Option<u64> {
    u64::try_from((sale_supply as u128).checked_mul(clearing_price as u128)? / PRICE_UNIT).ok()
}

/// Pool tokens that make the pool open at the clearing price.
pub fn pool_tokens_at(pool_sol: u64, clearing_price: u64, max: u64) -> Option<u64> {
    if clearing_price == 0 {
        return None;
    }
    let t = (pool_sol as u128).checked_mul(PRICE_UNIT)? / clearing_price as u128;
    Some(u64::try_from(t.min(max as u128)).ok()?)
}

pub fn bps_of(amount: u64, bps: u16) -> Option<u64> {
    u64::try_from((amount as u128).checked_mul(bps as u128)? / 10_000).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: u64 = 400_000;
    const FLOOR: u64 = 4_000;
    const DAY: i64 = 86_400;
    const STEP: i64 = 600;
    const SALE: u64 = 500_000_000_000_000;

    #[test]
    fn price_starts_high_and_ends_at_the_floor() {
        assert_eq!(price_at(START, FLOOR, DAY, STEP, 0), Some(START));
        assert_eq!(price_at(START, FLOOR, DAY, STEP, 599), Some(START));
        assert!(price_at(START, FLOOR, DAY, STEP, 600).unwrap() < START);
        assert_eq!(price_at(START, FLOOR, DAY, STEP, DAY), Some(FLOOR));
        assert_eq!(price_at(START, FLOOR, DAY, STEP, DAY * 9), Some(FLOOR));
    }

    #[test]
    fn price_never_rises() {
        let mut last = u64::MAX;
        for t in (0..DAY).step_by(97) {
            let p = price_at(START, FLOOR, DAY, STEP, t).unwrap();
            assert!(p <= last);
            last = p;
        }
    }

    #[test]
    fn every_buyer_is_charged_at_least_the_clearing_price() {
        // Buy at a higher price, clear lower: the overpayment is refundable
        // and what remains is never below the cost at the clearing price.
        let q = quote_buy(START, SALE, 3_000_000_000).unwrap();
        let clearing = 40_000;
        let back = overpaid(q.sol_cost, q.tokens_out, clearing).unwrap();
        assert!(q.sol_cost - back >= cost_of(q.tokens_out, clearing).unwrap());
        assert!(back > 0);
    }

    #[test]
    fn final_fill_is_clipped() {
        let q = quote_buy(40_000, 1_000_000_000, 5_000_000_000).unwrap();
        assert!(q.sells_out);
        assert_eq!(q.tokens_out, 1_000_000_000);
        assert_eq!(q.sol_cost, 40_000);
    }

    #[test]
    fn escrow_covers_pool_plus_refunds() {
        // Many odd-sized buys at falling prices, then check solvency.
        let mut sold = 0u64;
        let mut buys = vec![];
        let mut t = 0;
        while sold < SALE {
            let p = price_at(START, FLOOR, DAY, STEP, t).unwrap();
            let q = quote_buy(p, SALE - sold, 1_234_567_891 + t as u64 * 7).unwrap();
            sold += q.tokens_out;
            buys.push((q.sol_cost, q.tokens_out));
            t += 331;
            if q.sells_out {
                let clearing = p;
                let paid: u64 = buys.iter().map(|b| b.0).sum();
                let back: u64 = buys.iter().map(|b| overpaid(b.0, b.1, clearing).unwrap()).sum();
                assert!(paid - back >= raised(SALE, clearing).unwrap());
                return;
            }
        }
        panic!("never sold out");
    }

    #[test]
    fn pool_opens_at_the_clearing_price() {
        let t = pool_tokens_at(19_000_000_000, 40_000, SALE).unwrap();
        // 19 SOL at 40,000 lamports per 1,000 tokens = 475M tokens.
        assert_eq!(t, 475_000_000_000_000);
        assert_eq!(pool_tokens_at(19_000_000_000, 40_000, 1), Some(1));
    }
}
