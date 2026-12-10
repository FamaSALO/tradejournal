(function () {
  'use strict';

  const NS = (window.TJ = window.TJ || {});

  const BINANCE_PAIRS = [
    'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT',
    'AVAXUSDT', 'TRXUSDT', 'LINKUSDT', 'SUIUSDT', 'TONUSDT', 'DOTUSDT', 'SHIBUSDT',
    'LTCUSDT', 'BCHUSDT', 'UNIUSDT', 'NEARUSDT', 'APTUSDT', 'ICPUSDT', 'ARBUSDT',
    'OPUSDT', 'PEPEUSDT', 'WIFUSDT', 'BONKUSDT', 'FLOKIUSDT', 'AAVEUSDT', 'RENDERUSDT',
    'FETUSDT', 'TAOUSDT', 'INJUSDT', 'TIAUSDT', 'SEIUSDT', 'STXUSDT', 'IMXUSDT',
    'ATOMUSDT', 'FILUSDT', 'ETCUSDT', 'XLMUSDT', 'HBARUSDT', 'VETUSDT', 'ALGOUSDT',
    'SANDUSDT', 'MANAUSDT', 'AXSUSDT', 'GALAUSDT', 'APEUSDT', 'RUNEUSDT', 'LDOUSDT',
    'MKRUSDT', 'COMPUSDT', 'SNXUSDT', 'CRVUSDT', 'SUSHIUSDT', '1INCHUSDT', 'DYDXUSDT',
    'GMXUSDT', 'PENDLEUSDT', 'JUPUSDT', 'PYTHUSDT', 'WLDUSDT', 'ENAUSDT', 'ONDOUSDT',
    'STRKUSDT', 'ZKUSDT', 'NOTUSDT', 'DOGSUSDT', 'EIGENUSDT', 'NEIROUSDT', 'PNUTUSDT',
    'TRUMPUSDT', 'HYPEUSDT', 'BERAUSDT', 'KAITOUSDT', 'XMRUSDT', 'ZECUSDT', 'DASHUSDT',
    'EOSUSDT', 'IOTAUSDT', 'NEOUSDT', 'QNTUSDT', 'GRTUSDT', 'THETAUSDT', 'SUSDT',
    'FLOWUSDT', 'EGLDUSDT', 'KAVAUSDT', 'ROSEUSDT', 'ZILUSDT', 'ENJUSDT', 'CHZUSDT',
    'BATUSDT', 'ZRXUSDT', 'KNCUSDT', 'YFIUSDT', 'BALUSDT', 'ANKRUSDT', 'CELOUSDT',
    'ONEUSDT', 'HOTUSDT', 'IOSTUSDT', 'ICXUSDT', 'ONTUSDT', 'QTUMUSDT', 'RVNUSDT',
    'SCUSDT', 'STORJUSDT', 'WAVESUSDT', 'WOOUSDT', 'BLURUSDT', 'MAGICUSDT', 'CFXUSDT',
    'ARKMUSDT', 'CYBERUSDT', 'MEMEUSDT', 'ORDIUSDT', '1000SATSUSDT', 'JTOUSDT',
    'ACEUSDT', 'AIUSDT', 'XAIUSDT', 'MANTAUSDT', 'ALTUSDT', 'PIXELUSDT', 'PORTALUSDT',
    'AEVOUSDT', 'ETHFIUSDT', 'BOMEUSDT', 'OMNIUSDT', 'REZUSDT', 'BBUSDT', 'IOUSDT',
    'LISTAUSDT', 'ZROUSDT', 'POLUSDT', 'CATIUSDT', 'SCRUSDT', 'VIRTUALUSDT', 'ACTUSDT',
    'HMSTRUSDT', 'TURBOUSDT', 'POPCATUSDT', 'MEWUSDT', 'PENGUUSDT', 'USUALUSDT',
    'MOVEUSDT', 'VANAUSDT'
  ];

  const CLASSIC_PAIRS = [
    'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD', 'USDCAD',
    'XAUUSD', 'XAGUSD', 'BTCUSD', 'ETHUSD', 'NAS100', 'SPX500',
    'US30', 'AAPL', 'TSLA', 'NVDA', 'MSFT', 'AMZN'
  ];

  function normalize(raw) {
    return String(raw || '').trim().toUpperCase();
  }

  function getCatalog(userSymbols) {
    const seen = new Set();
    const out = [];

    function push(symbol, group) {
      const clean = normalize(symbol);
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      out.push({ symbol: clean, group: group });
    }

    (Array.isArray(userSymbols) ? userSymbols : []).forEach(function (sym) {
      push(sym, 'history');
    });
    BINANCE_PAIRS.forEach(function (sym) {
      push(sym, 'binance');
    });
    CLASSIC_PAIRS.forEach(function (sym) {
      push(sym, 'classic');
    });

    return out;
  }

  function allSymbols(userSymbols) {
    return getCatalog(userSymbols).map(function (item) {
      return item.symbol;
    });
  }

  NS.symbols = {
    BINANCE_PAIRS: BINANCE_PAIRS.slice(),
    CLASSIC_PAIRS: CLASSIC_PAIRS.slice(),
    getCatalog: getCatalog,
    allSymbols: allSymbols
  };
})();
