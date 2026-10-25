// Derived display only. Blend transaction simulation and execution are authoritative.
const R = 1_000_000_000_000n,
  F = 10_000_000n;
export const ceil = (n, d) => {
  if (n < 0n || d <= 0n) throw new Error("Invalid nonnegative quotient");
  return (n + d - 1n) / d;
};
export function derivePosition(
  rows,
  positions,
  now,
  poolStatus,
  paused,
  oracleDecimals = 7,
  minCollateral = 0n,
) {
  const entry = (map, index) =>
    map instanceof Map
      ? map.get(index)
      : Array.isArray(map)
        ? map.find(([k]) => k === index)?.[1]
        : map[index];
  let collateralBase = 0n,
    liabilityBase = 0n,
    oracleUsable = true;
  const values = rows.map((r) => {
    const index = r.reserve.config.index,
      scalar = 10n ** BigInt(r.reserve.config.decimals),
      p = r.price;
    // The pinned Blend V2 release accepts <=24h; this is explicitly not a custom policy.
    if (!p || p.price <= 0n || p.timestamp + 86400n < BigInt(now))
      oracleUsable = false;
    const col =
      ((entry(positions.collateral, index) ?? 0n) * r.reserve.data.b_rate) / R;
    const debt = ceil(
      (entry(positions.liabilities, index) ?? 0n) * r.reserve.data.d_rate,
      R,
    );
    const effectiveCol = (col * BigInt(r.reserve.config.c_factor)) / F;
    const effectiveDebt = ceil(debt * F, BigInt(r.reserve.config.l_factor));
    if (p) {
      collateralBase += (p.price * effectiveCol) / scalar;
      liabilityBase += ceil(p.price * effectiveDebt, scalar);
    }
    return { ...r, col, debt, scalar };
  });
  const headroom =
    collateralBase > liabilityBase ? collateralBase - liabilityBase : 0n;
  return {
    collateralBase,
    liabilityBase,
    oracleUsable,
    health: liabilityBase === 0n ? null : (collateralBase * F) / liabilityBase,
    liquidatable: oracleUsable && liabilityBase > collateralBase,
    rows: values.map((r) => {
      const l = BigInt(r.reserve.config.l_factor),
        cash = r.cash;
      const headroomAsset =
        r.price?.price > 0n
          ? (((headroom * r.scalar) / r.price.price) * l) / F
          : 0n;
      const supplied = (r.reserve.data.b_supply * r.reserve.data.b_rate) / R;
      const totalDebt = ceil(
        r.reserve.data.d_supply * r.reserve.data.d_rate,
        R,
      );
      const utilCeiling = (supplied * BigInt(r.reserve.config.max_util)) / F;
      const utilizationRoom =
        utilCeiling > totalDebt ? utilCeiling - totalDebt : 0n;
      const available = [headroomAsset, cash, utilizationRoom].reduce((a, b) =>
        a < b ? a : b,
      );
      let indicativeWithdrawable = null;
      const hasDebt = values.some((row) => row.debt > 0n);
      if (
        r.key === "collateral" &&
        [0, 1].includes(poolStatus) &&
        (!hasDebt || oracleUsable)
      ) {
        let requiredB = 0n;
        if (hasDebt) {
          const healthMinimum = ceil(liabilityBase * 10000100n, F);
          const requiredBase =
            healthMinimum > minCollateral ? healthMinimum : minCollateral;
          const requiredEffective = ceil(
            requiredBase * r.scalar,
            r.price.price,
          );
          const factor = BigInt(r.reserve.config.c_factor);
          if (factor > 0n) {
            const requiredUnderlying = ceil(requiredEffective * F, factor);
            requiredB = ceil(requiredUnderlying * R, r.reserve.data.b_rate);
          } else
            requiredB =
              entry(positions.collateral, r.reserve.config.index) ?? 0n;
        }
        const b = entry(positions.collateral, r.reserve.config.index) ?? 0n;
        const byHealth =
          ((b > requiredB ? b - requiredB : 0n) * r.reserve.data.b_rate) / R;
        indicativeWithdrawable = byHealth < cash ? byHealth : cash;
      }
      return {
        ...r,
        headroomAsset,
        utilizationRoom,
        indicativeWithdrawable,
        indicativeAvailable:
          oracleUsable &&
          !paused &&
          [0, 1].includes(poolStatus) &&
          r.reserve.config.enabled
            ? available
            : null,
      };
    }),
    oracleDecimals,
  };
}
// Display-rate curve from the pinned Blend V2 source, pool/src/pool/interest.rs.
// All factors and ir_mod in this release use seven decimals. This computes no debt.
export function indicativeApr(r) {
  const c = r.config,
    d = r.data,
    borrowed = ceil(d.d_supply * d.d_rate, R),
    supplied = (d.b_supply * d.b_rate) / R;
  const util = supplied === 0n ? 0n : ceil(borrowed * F, supplied),
    target = BigInt(c.util),
    mod = d.ir_mod;
  const mul = (a, b) => ceil(a * b, F);
  let rate;
  if (util <= target) {
    const part = target === 0n ? 0n : ceil(util * F, target);
    rate = mul(mul(part, BigInt(c.r_one)) + BigInt(c.r_base), mod);
  } else if (util <= 9500000n) {
    const part = ceil((util - target) * F, 9500000n - target);
    rate = mul(
      mul(part, BigInt(c.r_two)) + BigInt(c.r_one) + BigInt(c.r_base),
      mod,
    );
  } else {
    rate =
      mul(ceil((util - 9500000n) * F, 500000n), BigInt(c.r_three)) +
      mul(mod, BigInt(c.r_base) + BigInt(c.r_one) + BigInt(c.r_two));
  }
  return rate;
}
