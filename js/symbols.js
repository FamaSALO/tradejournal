(function () {
  'use strict';

  const NS = (window.TJ = window.TJ || {});

  const CRYPTO_PAIRS = [
    'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT',
    'AVAXUSDT', 'TRXUSDT', 'LINKUSDT', 'SUIUSDT', 'TONUSDT', 'DOTUSDT', 'SHIBUSDT',
    'LTCUSDT', 'BCHUSDT', 'UNIUSDT', 'NEARUSDT', 'APTUSDT', 'ICPUSDT', 'ARBUSDT',
    'OPUSDT', 'AAVEUSDT', 'RENDERUSDT', 'FETUSDT', 'TAOUSDT', 'INJUSDT', 'TIAUSDT',
    'SEIUSDT', 'STXUSDT', 'IMXUSDT', 'ATOMUSDT', 'FILUSDT', 'ETCUSDT', 'XLMUSDT',
    'HBARUSDT', 'VETUSDT', 'ALGOUSDT', 'SANDUSDT', 'MANAUSDT', 'AXSUSDT', 'GALAUSDT',
    'APEUSDT', 'RUNEUSDT', 'LDOUSDT', 'COMPUSDT', 'SNXUSDT', 'CRVUSDT', 'SUSHIUSDT',
    '1INCHUSDT', 'DYDXUSDT', 'GMXUSDT', 'PENDLEUSDT', 'JUPUSDT', 'PYTHUSDT', 'WLDUSDT',
    'ENAUSDT', 'ONDOUSDT', 'STRKUSDT', 'ZKUSDT', 'NOTUSDT', 'DOGSUSDT', 'EIGENUSDT',
    'XMRUSDT', 'ZECUSDT', 'DASHUSDT', 'IOTAUSDT', 'NEOUSDT', 'QNTUSDT', 'GRTUSDT',
    'THETAUSDT', 'SUSDT', 'FLOWUSDT', 'EGLDUSDT', 'KAVAUSDT', 'ROSEUSDT', 'ZILUSDT',
    'ENJUSDT', 'CHZUSDT', 'BATUSDT', 'ZRXUSDT', 'KNCUSDT', 'YFIUSDT', 'BALUSDT',
    'ANKRUSDT', 'CELOUSDT', 'ONEUSDT', 'HOTUSDT', 'IOSTUSDT', 'ICXUSDT', 'ONTUSDT',
    'QTUMUSDT', 'RVNUSDT', 'SCUSDT', 'STORJUSDT', 'WAVESUSDT', 'WOOUSDT', 'BLURUSDT',
    'MAGICUSDT', 'CFXUSDT', 'ARKMUSDT', 'CYBERUSDT', 'MEMEUSDT', 'ORDIUSDT', '1000SATSUSDT',
    'JTOUSDT', 'ACEUSDT', 'AIUSDT', 'XAIUSDT', 'MANTAUSDT', 'ALTUSDT', 'PIXELUSDT',
    'PORTALUSDT', 'AEVOUSDT', 'ETHFIUSDT', 'BOMEUSDT', 'OMNIUSDT', 'REZUSDT', 'BBUSDT',
    'IOUSDT', 'LISTAUSDT', 'ZROUSDT', 'POLUSDT', 'CATIUSDT', 'SCRUSDT', 'VIRTUALUSDT',
    'ACTUSDT', 'HMSTRUSDT', 'TURBOUSDT', 'POPCATUSDT', 'MEWUSDT', 'PENGUUSDT', 'USUALUSDT',
    'MOVEUSDT', 'VANAUSDT', 'PEPEUSDT', 'WIFUSDT', 'BONKUSDT', 'FLOKIUSDT', 'NEIROUSDT',
    'PNUTUSDT', 'TRUMPUSDT', 'HYPEUSDT', 'BERAUSDT', 'KAITOUSDT',
    'IPUSDT', 'PIUSDT', 'WLFIUSDT', 'PUMPUSDT', 'ASTERUSDT', 'FARTCOINUSDT', 'SPXUSDT',
    'KASUSDT', 'MNTUSDT', 'OKBUSDT', 'BGBUSDT', 'CROUSDT', 'JASMYUSDT', 'MORPHOUSDT',
    'AEROUSDT', 'RAYUSDT', 'DRIFTUSDT', 'DEEPUSDT', 'WALUSDT', 'KMNOUSDT', 'SYRUPUSDT',
    'ENSUSDT', 'CAKEUSDT', 'SKYUSDT', 'AIXBTUSDT', 'COOKIEUSDT', 'CGPTUSDT', 'BIOUSDT',
    'SOLVUSDT', 'ANIMEUSDT', 'LAYERUSDT', 'SHELLUSDT', 'REDUSDT', 'PARTIUSDT', 'BABYUSDT',
    'INITUSDT', 'SIGNUSDT', 'SOPHUSDT', 'LINEAUSDT', 'ZORAUSDT', 'SAHARAUSDT', 'NEWTUSDT',
    'SPKUSDT', 'RESOLVUSDT', 'HOMEUSDT', 'NXPCUSDT', 'HUMAUSDT', 'ERAUSDT', 'PROVEUSDT',
    'TOWNSUSDT', 'SOMIUSDT', 'OPENUSDT', 'MITOUSDT', 'AVNTUSDT', '0GUSDT', 'BARDUSDT',
    'HEMIUSDT', 'ZKCUSDT', 'XPLUSDT', 'MONUSDT', 'MELANIAUSDT', 'MOODENGUSDT', 'GOATUSDT',
    'GRASSUSDT', 'PAXGUSDT', 'RIVERUSDT', 'LABUSDT'
  ];

  const FOREX_PAIRS = [
    'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD', 'USDCAD', 'NZDUSD',
    'EURGBP', 'EURJPY', 'GBPJPY', 'AUDJPY', 'CADJPY', 'CHFJPY', 'EURAUD',
    'EURCAD', 'EURCHF', 'EURNZD', 'GBPAUD', 'GBPCAD', 'GBPCHF', 'GBPNZD',
    'AUDCAD', 'AUDCHF', 'AUDNZD', 'NZDJPY', 'NZDCAD', 'USDTRY', 'USDMXN',
    'USDZAR', 'USDCNH', 'USDHKD', 'USDSGD', 'USDPLN', 'USDSEK', 'USDNOK'
  ];

  const INDEX_PAIRS = [
    'SPX500', 'NAS100', 'US30', 'US2000', 'DXY', 'VIX', 'GER40', 'UK100',
    'FRA40', 'EU50', 'ESP35', 'SWI20', 'JP225', 'HK50', 'HKTECH', 'CN50',
    'AU200', 'TWINDEX', 'INDIA50', 'IMOEX'
  ];

  const COMMODITY_PAIRS = [
    'XAUUSD', 'XAGUSD', 'SILVER', 'XPTUSD', 'XPDUSD', 'USOIL', 'UKOIL', 'NATGAS', 'COPPER'
  ];

  const STOCK_PAIRS = [
    'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'BRK.B', 'AVGO',
    'TSM', 'AMD', 'INTC', 'NFLX', 'ORCL', 'CRM', 'ADBE', 'PLTR', 'COIN',
    'MSTR', 'HOOD', 'PYPL', 'SQ', 'SHOP', 'UBER', 'ABNB', 'SPOT', 'NET',
    'CRWD', 'SNOW', 'ARM', 'SMCI', 'MU', 'QCOM', 'JPM', 'BAC', 'GS', 'V',
    'MA', 'DIS', 'KO', 'PEP', 'MCD', 'NKE', 'SBUX', 'WMT', 'COST', 'JNJ',
    'LLY', 'PFE', 'XOM', 'CVX', 'BA', 'CAT', 'BABA', 'PDD', 'JD', 'SPY',
    'QQQ', 'IWM', 'TLT', 'GLD'
  ];

  function normalize(raw) {
    return String(raw || '').trim().toUpperCase();
  }

  const BUILTIN_GROUPS = Object.create(null);
  const BUILTIN_CATALOG = [];
  function registerGroup(list, group) {
    for (let i = 0; i < list.length; i++) {
      const clean = normalize(list[i]);
      if (clean && !BUILTIN_GROUPS[clean]) {
        BUILTIN_GROUPS[clean] = group;
        BUILTIN_CATALOG.push({ symbol: clean, group: group });
      }
    }
  }
  registerGroup(CRYPTO_PAIRS, 'crypto');
  registerGroup(FOREX_PAIRS, 'forex');
  registerGroup(INDEX_PAIRS, 'indices');
  registerGroup(COMMODITY_PAIRS, 'commodities');
  registerGroup(STOCK_PAIRS, 'stocks');

  function getCatalog(userSymbols) {
    const seen = new Set();
    const out = [];

    if (Array.isArray(userSymbols) && userSymbols.length) {
      for (let i = 0; i < userSymbols.length; i++) {
        const clean = normalize(userSymbols[i]);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push({ symbol: clean, group: BUILTIN_GROUPS[clean] || '' });
      }
    }
    for (let i = 0; i < BUILTIN_CATALOG.length; i++) {
      const item = BUILTIN_CATALOG[i];
      if (seen.has(item.symbol)) continue;
      seen.add(item.symbol);
      out.push(item);
    }

    return out;
  }

  function allSymbols(userSymbols) {
    const seen = new Set();
    const out = [];

    if (Array.isArray(userSymbols) && userSymbols.length) {
      for (let i = 0; i < userSymbols.length; i++) {
        const clean = normalize(userSymbols[i]);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
      }
    }
    for (let i = 0; i < BUILTIN_CATALOG.length; i++) {
      const symbol = BUILTIN_CATALOG[i].symbol;
      if (seen.has(symbol)) continue;
      seen.add(symbol);
      out.push(symbol);
    }

    return out;
  }

  NS.symbols = {
    CRYPTO_PAIRS: CRYPTO_PAIRS.slice(),
    FOREX_PAIRS: FOREX_PAIRS.slice(),
    INDEX_PAIRS: INDEX_PAIRS.slice(),
    COMMODITY_PAIRS: COMMODITY_PAIRS.slice(),
    STOCK_PAIRS: STOCK_PAIRS.slice(),
    getCatalog: getCatalog,
    allSymbols: allSymbols
  };
})();
