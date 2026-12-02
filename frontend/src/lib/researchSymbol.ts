// InstrumentResearch only accepts tickers matching this shape (the same
// regex guards `tkr` in pages/InstrumentResearch.tsx) -- indices (^FTSE), FX
// pairs (EURGBP=X) and commodity futures (GC=F) fail it and have no research
// page, while crypto pairs such as BTC-USD pass. Link to /research/:ticker
// only when this is true (#7218, #7330).
export function isLinkableSymbol(symbol: string): boolean {
  return /^[A-Za-z0-9.-]{1,10}$/.test(symbol);
}
