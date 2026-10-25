// Display calculations only. Current contract simulation remains authoritative.
export function collateralQuote(debt, price, bonusBps) {
  if (
    typeof debt !== "bigint" ||
    debt <= 0n ||
    typeof price !== "bigint" ||
    price <= 0n
  )
    return undefined;
  const numerator = debt * 10_000_000n * (10_000n + BigInt(bonusBps));
  const denominator = price * 10_000n;
  return (numerator + denominator - 1n) / denominator;
}
export function availableCredit(s) {
  if (
    !s.position ||
    s.position.error ||
    !s.config ||
    s.config.error ||
    !s.custody ||
    s.custody.error ||
    !s.nav ||
    s.nav.error ||
    s.supplier !== true ||
    typeof s.available !== "bigint" ||
    typeof s.liquidity !== "bigint"
  )
    return undefined;
  if (
    s.config.paused ||
    s.position.impaired ||
    !s.custody.authorized ||
    s.custody.shortfall !== 0n
  )
    return 0n;
  return s.available < s.liquidity ? s.available : s.liquidity;
}
