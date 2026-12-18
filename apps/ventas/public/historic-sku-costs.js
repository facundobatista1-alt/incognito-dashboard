(function (root) {
  const targetSkus = new Set([
    "con-cortlb-cort", "pan-bag-bord", "sh-jor-nk2", "pan-lin-3d", "over-cortw-dtf",
    "over-lib-dtf", "over-corttig-dtf", "pan-sstb-ad", "over-hellr-dtf", "camp-noct-nk",
    "con-ami-dtf", "over-baleg-dtf", "con-bmwp-dtf", "over-nk-03-dtf", "morr-lin-nk",
    "over-snak-dtf", "con-buzb-dtf", "cam-sann2-nk", "over-cz-25-dtf", "gorr-bord-nike", "morr-arr-nk"
  ]);
  // Costs recovered from the same historical line IDs in the October backup.
  const recoveredCosts = new Map([
    ["8804:2060167330:1:pan-micr-ad", 11000],
    ["8780:2058985742:1:rem-am-03-01-dtf", 7000]
  ]);
  const key = value => String(value || "").trim().toLowerCase();

  function fillMissingHistoricSkuCosts(rows, skuPrices) {
    const prices = new Map();
    for (const [sku, price] of Object.entries(skuPrices || {})) {
      const skuKey = key(sku);
      const cost = Number(price);
      if (!targetSkus.has(skuKey) || !Number.isFinite(cost) || cost <= 0) continue;
      prices.set(skuKey, prices.has(skuKey) && prices.get(skuKey) !== cost ? null : cost);
    }
    return rows.map((row) => {
      if (Number(row.purchasePrice ?? 0) !== 0) return row;
      const sku = key(row.sku);
      const purchasePrice = recoveredCosts.get(`${key(row.internalOrderNumber)}:${key(row.id)}:${sku}`) ?? prices.get(sku);
      return purchasePrice ? { ...row, purchasePrice } : row;
    });
  }

  if (typeof module === "object" && module.exports) module.exports = fillMissingHistoricSkuCosts;
  else root.fillMissingHistoricSkuCosts = fillMissingHistoricSkuCosts;
})(globalThis);
