import { Link } from "react-router-dom";

export function How() {
  return (
    <div className="wrap">
      <h1 className="page-title">How it works</h1>
      <ol className="steps">
        <li>
          <section className="panel">
            <h2>A coin opens at a high price</h2>
            <p>
              Every coin gets a fixed supply of 1 billion. Half goes on sale; the rest is held for its trading
              pool. Nobody can mint more and nobody can freeze your tokens. The sale opens at a price that is
              set deliberately high.
            </p>
          </section>
        </li>
        <li>
          <section className="panel">
            <h2>The price steps down on a timer</h2>
            <p>
              Every few minutes the price drops by the same step, until it reaches a floor at the end of the
              sale. The coin page shows the price now, the next price, and a countdown to the next drop. Buy
              whenever the price looks right to you.
            </p>
            <p>
              Your SOL goes into the coin’s escrow, not to the creator. Nobody can sell or exit while the sale
              runs, so nobody can dump on you during it.
            </p>
          </section>
        </li>
        <li>
          <section className="panel">
            <h2>The last buy sets everyone’s price</h2>
            <p>
              <strong>When the last token on sale is bought,</strong> the price at that moment is the clearing
              price, and every buyer pays it. If you bought earlier at a higher price, the difference comes back
              to you with your tokens. Buying first never costs more than buying last, so racing bots to the
              open gains nothing.
            </p>
            <p>
              The escrow then opens a Raydium pool at the clearing price and burns the LP tokens, so the
              liquidity can never be pulled. Reserved tokens the pool doesn’t need are burned too. Your tokens
              and refund are sent to you automatically, or you can claim them from <Link to="/me">My buys</Link>.
            </p>
          </section>
        </li>
        <li>
          <section className="panel">
            <h2>If it doesn’t sell out, it’s refunded</h2>
            <p>
              If the sale reaches its end with tokens left, the coin ends there and every buyer gets back the
              SOL they paid, minus the small refund fee shown on the coin’s page.
            </p>
          </section>
        </li>
        <li>
          <section className="panel">
            <h2>What this doesn’t cover</h2>
            <p>
              The clearing price and the refund protect you during the sale. Once a coin is trading on Raydium,
              its price can go anywhere, including to zero. Step Pad is in beta and its contract has not had a
              professional audit. Only buy what you can afford to lose.
            </p>
          </section>
        </li>
      </ol>
    </div>
  );
}
