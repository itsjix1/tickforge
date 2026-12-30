import type { TimeLeft } from '../lib/time-left.ts';

/** Every text of the interface. `ar.ts` must have the same shape. */
export const en = {
  title: 'Tickforge: a practice market with fake money',
  practice: 'Practice market',
  practiceLong: 'Fake money, simulated prices',
  otherLanguage: 'العربية',
  switchLanguage: 'Switch to Arabic',
  skipToContent: 'Skip to content',

  nav: {
    label: 'Main',
    trade: 'Trade',
    portfolio: 'Portfolio',
    leaderboard: 'Leaderboard',
    help: 'Help',
  },

  welcome: {
    heading: 'See how prices form',
    intro:
      'A live practice market with one asset. Every price you see comes from an order that somebody placed: you, other visitors or our trading bots.',
    points: [
      'You start with play money and practice units.',
      'Buy, sell and watch the market react.',
      'No sign-up, no personal data, nothing to lose.',
    ],
    start: 'Start with a demo account',
    starting: 'Opening your account',
    waking: 'The market is waking up. Your account opens by itself in a moment.',
    preview: 'The market right now',
    disclaimer:
      'Fake money only. Prices are simulated and unrelated to any real market. This is not financial advice.',
    failed: 'We could not open an account. Check your connection and try again.',
    limited: (time: string) =>
      `Many accounts were opened from your network. You can open the next one at ${time}.`,
    busy: 'The market is not accepting new accounts right now. Try again in a moment.',
    expired:
      'This market does not know your saved account any more. Its data was probably reset. You can start again with a new one.',
  },

  status: {
    connecting: 'Connecting',
    connected: 'Live',
    disconnected: 'Reconnecting',
    limited: 'Waiting',
    waking: 'Waking up',
    wakingLong: 'The market is waking up. This takes a moment, and orders wait until it is ready.',
    limitedLong:
      'There are too many connections from your network. We will try again in a moment.',
    paused: 'Paused',
    pausedLong:
      'Paused, because this page was not used for a while. Move the pointer, tap or press a key to go on.',
    unauthorized: 'Signed out',
    unsupported: 'Update needed',
    closed: 'Offline',
    offline: 'Offline',
    offlineEmpty: 'You are offline. The market appears as soon as you are connected again.',
    offlineSince: (time: string) =>
      `You are offline. The prices below are from ${time} and not live. Orders are possible again once you are connected.`,
    notLive: 'Not live',
    unavailable: 'Not available offline',
    stale: 'Connection lost. The prices below may be out of date. We keep trying to reconnect.',
    retry: 'Try now',
    outdated: 'The market has been updated. Reload the page to continue.',
    reload: 'Reload',
  },

  update: {
    available: 'Update available',
    waiting: 'Updating as soon as the result of your order is known',
    now: 'Update',
    later: 'Later',
  },

  install: {
    offer: 'Tickforge also works as an app.',
    button: 'Install app',
    dismiss: 'Do not offer the app again',
    heading: 'Add Tickforge to your Home Screen',
    steps: [
      'In Safari, tap Share. If you do not see it, tap the menu button next to the address first.',
      'Scroll down and tap Add to Home Screen.',
      'Keep Open as Web App switched on and tap Add.',
    ],
    missing: 'Is Add to Home Screen missing? Tap Edit Actions at the end of the list and add it.',
    ownAccount:
      'The app keeps its data apart from Safari, so it starts with a new demo account.',
    close: 'Close',
  },

  market: {
    lastPrice: 'Last price',
    up: 'Up from the trade before',
    down: 'Down from the trade before',
    bid: 'Bid',
    ask: 'Ask',
    spread: 'Spread',
    none: 'None',
    waiting: 'Waiting for the first trade',
  },

  /** Short names for the tabs on narrow screens. */
  panels: {
    label: 'Trading panels',
    order: 'Order',
    book: 'Book',
    trades: 'Trades',
    orders: 'Activity',
  },

  chart: {
    heading: 'Price chart',
    interval: 'Candle length',
    intervals: { '1m': '1m', '5m': '5m', '15m': '15m' },
    intervalNames: { '1m': '1 minute', '5m': '5 minutes', '15m': '15 minutes' },
    open: 'Open',
    high: 'High',
    low: 'Low',
    close: 'Close',
    volume: 'Volume',
    loading: 'Loading the chart',
    empty: 'No trades yet. The first one starts the chart.',
    keys: 'Candlestick chart. Use the left and right arrow keys to move, plus and minus to zoom, and End to return to the latest candle.',
    rising: 'Hollow: price rose',
    falling: 'Filled: price fell',
    attribution: 'Charts by TradingView Lightweight Charts™',
  },

  book: {
    heading: 'Order book',
    price: 'Price',
    quantity: 'Quantity',
    total: 'Total',
    asks: 'Asks, people selling',
    bids: 'Bids, people buying',
    usePrice: (price: string) => `Use price ${price}`,
    loading: 'Loading the order book',
    empty: 'No open orders. Place a limit order to be the first.',
    noAsks: 'Nobody is selling',
    noBids: 'Nobody is buying',
  },

  trades: {
    heading: 'Recent trades',
    time: 'Time',
    bought: 'Bought',
    sold: 'Sold',
    loading: 'Loading trades',
    empty: 'No trades yet',
  },

  order: {
    heading: 'Place an order',
    side: 'Side',
    buy: 'Buy',
    sell: 'Sell',
    type: 'Order type',
    limit: 'Limit',
    market: 'Market',
    limitHint: 'Trades only at your price or better. Waits in the book until then.',
    marketHint: 'Trades at once at the best prices in the book.',
    price: 'Price',
    quantity: 'Quantity',
    units: 'units',
    shortcuts: 'Share of what you can afford',
    max: 'Max',
    available: 'Available',
    costAtMost: 'Costs at most',
    receiveAtLeast: 'Brings at least',
    costAbout: 'Costs about',
    receiveAbout: 'Brings about',
    averagePrice: 'Average price',
    partial: (quantity: string) =>
      `The book can fill only ${quantity} right now. The rest will be cancelled.`,
    submitBuy: 'Place buy order',
    submitSell: 'Place sell order',
    sending: 'Sending',
    offline: 'You are offline, so no order can be placed.',
    unknown:
      'No answer yet. We are asking again with the same order ID, so your order cannot be placed twice.',
    placed: (quantity: string, price: string) => `Order placed: ${quantity} at ${price}`,
    bought: (quantity: string, price: string) => `Bought ${quantity} at ${price}`,
    sold: (quantity: string, price: string) => `Sold ${quantity} at ${price}`,
    resting: (quantity: string) => `${quantity} waiting in the book`,
    unfilled: (quantity: string) => `${quantity} not filled and cancelled`,
    nothingFilled: 'Nothing was filled. The other side of the book was empty.',
    ownOrderNext: (quantity: string) =>
      `${quantity} cancelled, because your own order was next in the book. You cannot trade with yourself.`,
  },

  errors: {
    priceMissing: 'Enter a price.',
    priceInvalid: 'Enter a price such as 100.80.',
    priceDecimals: 'Use at most two decimals.',
    priceRange: 'Enter a price from 0.01 to 10,000,000.00.',
    quantityMissing: 'Enter a quantity.',
    quantityInvalid: 'Enter a whole number.',
    quantityRange: 'Enter a quantity from 1 to 500,000,000.',
    notEnoughCash: 'This costs more than your available cash.',
    notEnoughAsset: 'This is more than your available units.',
    orderTooLarge: 'This order is too large. Lower the price or the quantity.',
    nobodySells: 'Nobody is selling right now. Place a limit order instead.',
    nobodyBuys: 'Nobody is buying right now. Place a limit order instead.',
  },

  /** By error code of the server. */
  refusals: {
    RATE_LIMITED: 'Not placed: too many requests in a short time. Wait a moment and try again.',
    INSUFFICIENT_CASH: 'Not placed: the price moved and the order now costs more than your cash.',
    INSUFFICIENT_ASSET: 'Not placed: you do not have enough available units.',
    NOTIONAL_TOO_LARGE: 'Not placed: the order is too large.',
    SEASON_ENDED:
      'The season of this order has ended, and the order with it. Your new balances are unchanged.',
    QUEUE_FULL: 'Not placed: the market is very busy. Try again in a moment.',
    UNAVAILABLE: 'Not placed: the market is restarting. Try again in a moment.',
    other: 'Not placed: the market refused this order.',
  },

  orders: {
    heading: 'Open orders',
    fills: 'My fills',
    panel: 'My activity',
    side: 'Side',
    price: 'Price',
    filled: 'Filled',
    quantity: 'Quantity',
    value: 'Value',
    time: 'Time',
    cancel: 'Cancel',
    cancelOrder: (side: string, quantity: string, price: string) =>
      `Cancel: ${side} ${quantity} at ${price}`,
    cancelled: 'Order cancelled',
    notOpen: 'This order was already filled or cancelled.',
    cancelTooFast:
      'Not cancelled yet: too many requests in a short time. Wait a moment and try again.',
    cancelFailed: 'We could not confirm this. Trying again is safe.',
    empty: 'No open orders. A limit order waits here until somebody trades with it.',
    emptyFills: 'No fills yet. Your trades will appear here.',
    more: 'Only some of your open orders are shown.',
    loading: 'Loading your orders',
    yourOrderFilled: 'Your order was filled',
  },

  portfolio: {
    heading: 'Portfolio',
    totalValue: 'Total value',
    profit: 'Profit',
    loss: 'Loss',
    unchanged: 'No change',
    since: 'since you started with',
    noPrice: 'Your total appears after the first trade, when there is a price.',
    cash: 'Cash',
    asset: 'Units',
    assetValue: 'Worth',
    available: 'Available',
    reserved: 'Reserved',
    reservedNote:
      'Reserved amounts are set aside for your open orders. Cancel an order to get them back.',
    method:
      'Your units are valued at the median price of the last 5,000 units traded, so one small trade cannot change your result. The result includes price changes of the units you started with.',
    loading: 'Loading your portfolio',
    name: 'Your name in this market',
  },

  leaderboard: {
    heading: 'Leaderboard',
    intro: 'Return since each account was opened. You appear after your first trade.',
    people: 'People',
    bots: 'Bots',
    bot: 'Bot',
    you: 'You',
    rank: 'Rank',
    name: 'Name',
    result: 'Return',
    botsNote: 'Programs that keep the market moving',
    emptyPeople: 'Nobody has traded yet. Be the first.',
    emptyBots: 'No bot has traded yet.',
    loading: 'Loading the leaderboard',
    failed: 'The leaderboard is not available right now. We keep trying.',
    yourRank: 'Your rank',
  },

  season: {
    name: (number: string) => `Season ${number}`,
    left: ({ days, hours, minutes }: TimeLeft) =>
      days > 0
        ? `${days} d ${hours} h left`
        : hours > 0
          ? `${hours} h ${minutes} min left`
          : minutes > 0
            ? `${minutes} min left`
            : 'Less than a minute left',
    ending: 'Ending now',
    started: (number: string) =>
      `Season ${number} has begun. Everybody starts again with the same balances. Your account and your name stay.`,
    choose: 'Season',
    current: (name: string) => `${name} (now)`,
    intro:
      'Return since the season began, or since the account was opened if that was later. You appear after your first trade.',
    endsAt: (day: string, time: string) => `This season ends on ${day} at ${time}.`,
    endsAfter: (count: string) =>
      `This season ends after ${count} more orders and cancellations in the whole market.`,
    endsAtOrAfter: (day: string, time: string, count: string) =>
      `This season ends on ${day} at ${time}, or earlier after ${count} more orders and cancellations in the whole market.`,
    endsNever: 'This season has no planned end.',
    ended: (day: string, time: string) => `Final result. This season ended on ${day} at ${time}.`,
    about:
      'The market runs in seasons. When one ends, its orders and trades are removed and everybody starts again with the same balances. The final leaderboard is kept.',
  },

  help: {
    heading: 'How this market works',
    intro:
      'Prices are not set by anyone. They come from people and bots who offer to buy and sell.',
    now: 'Right now',
    terms: [
      {
        id: 'bid',
        name: 'Bid',
        text: 'The highest price somebody currently offers to pay. If you sell at once, this is the price you get.',
      },
      {
        id: 'ask',
        name: 'Ask',
        text: 'The lowest price somebody currently accepts for selling. If you buy at once, this is the price you pay.',
      },
      {
        id: 'spread',
        name: 'Spread',
        text: 'The gap between bid and ask. Buying and selling again at once costs you this much per unit.',
      },
      {
        id: 'limit',
        name: 'Limit order',
        text: 'You choose the price. The order waits in the book until somebody accepts it, or until you cancel. You never get a worse price, but it may never be filled.',
      },
      {
        id: 'market',
        name: 'Market order',
        text: 'You choose only the quantity. The order trades at once with the best orders in the book. A large order moves through several prices.',
      },
      {
        id: 'reserved',
        name: 'Reserved',
        text: 'While a limit order waits, its cash or units are set aside so that you cannot spend them twice.',
      },
    ],
    aboutHeading: 'About this practice market',
    about: [
      'All money is fake, and nothing can be paid in or out.',
      'Trading bots react to a simulated value. No real market data is used.',
      'The bots pause when nobody is watching.',
      'Your account is stored only in this browser. If you clear its data, the account cannot be recovered.',
    ],
    restartTour: 'Show the tour again',
    licenses: 'Open source licenses',
  },

  tour: {
    label: 'Short tour',
    step: (current: number, total: number) => `${current} of ${total}`,
    skip: 'Skip tour',
    next: 'Next',
    back: 'Back',
    done: 'Start trading',
    steps: {
      chart: {
        heading: 'The price over time',
        text: 'Each candle shows how the price moved in one period. Hollow candles rose, filled candles fell.',
      },
      book: {
        heading: 'Who wants to trade',
        text: 'Asks are offers to sell, bids are offers to buy. The gap in the middle is the spread. Choose a price to copy it into your order.',
      },
      order: {
        heading: 'Place your order',
        text: 'A limit order waits for your price. A market order trades at once. You always see the estimated cost first.',
      },
      orders: {
        heading: 'Follow your orders',
        text: 'Waiting orders and your completed trades appear here. You can cancel a waiting order at any time.',
      },
    },
  },
  dismiss: 'Dismiss',
};

export type Messages = typeof en;
