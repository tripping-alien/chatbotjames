// Standalone bundle of JAMES Tool Router for offline & file:/// execution
(function(global) {
  'use strict';
// Currency symbol + name -> ISO code
const CURRENCY_MAP = {
    // Symbols
    '$': 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₪': 'ILS',
    '₹': 'INR', '₩': 'KRW', '₺': 'TRY', '₽': 'RUB', 'R$': 'BRL',
    '₴': 'UAH', '₸': 'KZT', '₱': 'PHP', '₫': 'VND', '฿': 'THB',
    '₦': 'NGN', '₵': 'GHS', 'zł': 'PLN', 'CHF': 'CHF',
    'kr': 'SEK', 'Rp': 'IDR', 'RM': 'MYR', 'S$': 'SGD', 'HK$': 'HKD',
    'A$': 'AUD', 'C$': 'CAD', 'NZ$': 'NZD', 'NT$': 'TWD', 'Mex$': 'MXN',
    'SAR': 'SAR', 'AED': 'AED',
    // Major & global currencies (names, aliases, ISO codes)
    dollar: 'USD', dollars: 'USD', usd: 'USD', buck: 'USD', bucks: 'USD', 'us dollar': 'USD', 'us dollars': 'USD',
    euro: 'EUR', euros: 'EUR', eur: 'EUR',
    pound: 'GBP', pounds: 'GBP', gbp: 'GBP', sterling: 'GBP', 'british pound': 'GBP', 'british pounds': 'GBP',
    yen: 'JPY', jpy: 'JPY', 'japanese yen': 'JPY',
    shekel: 'ILS', shekels: 'ILS', 'new shekel': 'ILS', 'israeli shekel': 'ILS', ils: 'ILS', nis: 'ILS',
    franc: 'CHF', francs: 'CHF', 'swiss franc': 'CHF', chf: 'CHF',
    won: 'KRW', krw: 'KRW', 'korean won': 'KRW',
    ruble: 'RUB', rubles: 'RUB', rouble: 'RUB', roubles: 'RUB', rub: 'RUB',
    rupee: 'INR', rupees: 'INR', 'indian rupee': 'INR', inr: 'INR',
    yuan: 'CNY', cny: 'CNY', rmb: 'CNY', renminbi: 'CNY', 'chinese yuan': 'CNY',
    cad: 'CAD', 'canadian dollar': 'CAD', 'canadian dollars': 'CAD',
    aud: 'AUD', 'australian dollar': 'AUD', 'australian dollars': 'AUD',
    nzd: 'NZD', 'new zealand dollar': 'NZD', 'kiwi dollar': 'NZD',
    hkd: 'HKD', 'hong kong dollar': 'HKD',
    sgd: 'SGD', 'singapore dollar': 'SGD',
    twd: 'TWD', 'taiwan dollar': 'TWD', 'new taiwan dollar': 'TWD',
    real: 'BRL', reais: 'BRL', brl: 'BRL', 'brazilian real': 'BRL',
    peso: 'MXN', pesos: 'MXN', mxn: 'MXN', 'mexican peso': 'MXN',
    ars: 'ARS', 'argentine peso': 'ARS',
    cop: 'COP', 'colombian peso': 'COP',
    clp: 'CLP', 'chilean peso': 'CLP',
    pen: 'PEN', sol: 'PEN', soles: 'PEN', 'peruvian sol': 'PEN',
    uyu: 'UYU', 'uruguayan peso': 'UYU',
    bob: 'BOB', boliviano: 'BOB',
    pyg: 'PYG', guarani: 'PYG',
    crc: 'CRC', colon: 'CRC',
    gtq: 'GTQ', quetzal: 'GTQ',
    dop: 'DOP', 'dominican peso': 'DOP',
    jmd: 'JMD', 'jamaican dollar': 'JMD',
    ttd: 'TTD', 'trinidad dollar': 'TTD',
    ves: 'VES', bolivar: 'VES',
    // Middle East & North Africa
    dirham: 'AED', dirhams: 'AED', aed: 'AED', 'emirati dirham': 'AED', 'uae dirham': 'AED',
    riyal: 'SAR', riyals: 'SAR', sar: 'SAR', 'saudi riyal': 'SAR',
    qar: 'QAR', 'qatari riyal': 'QAR',
    kwd: 'KWD', 'kuwaiti dinar': 'KWD',
    bhd: 'BHD', 'bahraini dinar': 'BHD',
    omr: 'OMR', 'omani rial': 'OMR',
    jod: 'JOD', 'jordanian dinar': 'JOD',
    lbp: 'LBP', 'lebanese pound': 'LBP',
    iqd: 'IQD', 'iraqi dinar': 'IQD',
    irr: 'IRR', 'iranian rial': 'IRR',
    egp: 'EGP', 'egyptian pound': 'EGP',
    mad: 'MAD', 'moroccan dirham': 'MAD',
    tnd: 'TND', 'tunisian dinar': 'TND',
    dzd: 'DZD', 'algerian dinar': 'DZD',
    lyd: 'LYD', 'libyan dinar': 'LYD',
    // Europe
    lira: 'TRY', 'turkish lira': 'TRY', 'try': 'TRY',
    krona: 'SEK', kronor: 'SEK', sek: 'SEK', 'swedish krona': 'SEK',
    krone: 'DKK', kroner: 'DKK', dkk: 'DKK', 'danish krone': 'DKK',
    nok: 'NOK', 'norwegian krone': 'NOK',
    isk: 'ISK', 'icelandic krona': 'ISK',
    zloty: 'PLN', pln: 'PLN', 'polish zloty': 'PLN',
    forint: 'HUF', huf: 'HUF', 'hungarian forint': 'HUF',
    czk: 'CZK', koruna: 'CZK', 'czech koruna': 'CZK',
    ron: 'RON', leu: 'RON', 'romanian leu': 'RON',
    bgn: 'BGN', lev: 'BGN', 'bulgarian lev': 'BGN',
    rsd: 'RSD', 'serbian dinar': 'RSD',
    uah: 'UAH', hryvnia: 'UAH', 'ukrainian hryvnia': 'UAH',
    byn: 'BYN', 'belarusian ruble': 'BYN',
    mdl: 'MDL', 'moldovan leu': 'MDL',
    gel: 'GEL', lari: 'GEL', 'georgian lari': 'GEL',
    amd: 'AMD', dram: 'AMD', 'armenian dram': 'AMD',
    azn: 'AZN', manat: 'AZN', 'azerbaijani manat': 'AZN',
    all: 'ALL', lek: 'ALL', 'albanian lek': 'ALL',
    bam: 'BAM', mkd: 'MKD',
    // Asia & Pacific
    baht: 'THB', thb: 'THB', 'thai baht': 'THB',
    ringgit: 'MYR', myr: 'MYR', 'malaysian ringgit': 'MYR',
    rupiah: 'IDR', idr: 'IDR', 'indonesian rupiah': 'IDR',
    php: 'PHP', 'philippine peso': 'PHP',
    vnd: 'VND', dong: 'VND', 'vietnamese dong': 'VND',
    pkr: 'PKR', 'pakistani rupee': 'PKR',
    bdt: 'BDT', taka: 'BDT', 'bangladeshi taka': 'BDT',
    lkr: 'LKR', 'sri lankan rupee': 'LKR',
    npr: 'NPR', 'nepalese rupee': 'NPR',
    kzt: 'KZT', tenge: 'KZT', 'kazakhstani tenge': 'KZT',
    uzs: 'UZS', som: 'UZS', 'uzbekistani som': 'UZS',
    kgs: 'KGS', tjs: 'TJS', mnt: 'MNT', tugrik: 'MNT',
    khr: 'KHR', riel: 'KHR', lak: 'LAK', mmk: 'MMK', kyat: 'MMK',
    mop: 'MOP', bnd: 'BND', fjd: 'FJD',
    // Sub-Saharan Africa
    zar: 'ZAR', rand: 'ZAR', 'south african rand': 'ZAR',
    ngn: 'NGN', naira: 'NGN', 'nigerian naira': 'NGN',
    kes: 'KES', 'kenyan shilling': 'KES',
    ghs: 'GHS', cedi: 'GHS', 'ghanaian cedi': 'GHS',
    etb: 'ETB', birr: 'ETB', 'ethiopian birr': 'ETB',
    tzs: 'TZS', 'tanzanian shilling': 'TZS',
    ugx: 'UGX', 'ugandan shilling': 'UGX',
    rwf: 'RWF', zmw: 'ZMW', bwp: 'BWP', mur: 'MUR',
    xof: 'XOF', xaf: 'XAF', 'cfa franc': 'XOF',
    // Crypto
    bitcoin: 'BTC', btc: 'BTC', ethereum: 'ETH', eth: 'ETH',
};

function resolveCurrency(str) {
    const key = str.trim().toLowerCase();
    if (CURRENCY_MAP[key]) return CURRENCY_MAP[key];
    if (CURRENCY_MAP[str.trim()]) return CURRENCY_MAP[str.trim()];
    
    // Only fallback to ISO code if it strictly looks like a 3-letter code
    const upper = str.trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(upper)) return upper;
    
    return null;
}

// City / country / region -> IANA timezone
const TIMEZONE_MAP = {
    // North America
    'new york': 'America/New_York', 'nyc': 'America/New_York', 'new york city': 'America/New_York',
    'boston': 'America/New_York', 'miami': 'America/New_York', 'atlanta': 'America/New_York',
    'washington': 'America/New_York', 'washington dc': 'America/New_York', 'philadelphia': 'America/New_York',
    'detroit': 'America/Detroit', 'usa': 'America/New_York', 'united states': 'America/New_York', 'us': 'America/New_York',
    'los angeles': 'America/Los_Angeles', 'la': 'America/Los_Angeles', 'san francisco': 'America/Los_Angeles',
    'sf': 'America/Los_Angeles', 'san diego': 'America/Los_Angeles', 'las vegas': 'America/Los_Angeles',
    'seattle': 'America/Los_Angeles', 'portland': 'America/Los_Angeles',
    'chicago': 'America/Chicago', 'dallas': 'America/Chicago', 'houston': 'America/Chicago',
    'austin': 'America/Chicago', 'minneapolis': 'America/Chicago', 'new orleans': 'America/Chicago',
    'denver': 'America/Denver', 'salt lake city': 'America/Denver', 'phoenix': 'America/Phoenix',
    'anchorage': 'America/Anchorage', 'alaska': 'America/Anchorage',
    'honolulu': 'Pacific/Honolulu', 'hawaii': 'Pacific/Honolulu',
    'toronto': 'America/Toronto', 'ottawa': 'America/Toronto', 'montreal': 'America/Toronto',
    'canada': 'America/Toronto', 'canada east': 'America/Toronto',
    'vancouver': 'America/Vancouver', 'canada west': 'America/Vancouver',
    'calgary': 'America/Edmonton', 'edmonton': 'America/Edmonton', 'winnipeg': 'America/Winnipeg',
    'halifax': 'America/Halifax',
    'mexico city': 'America/Mexico_City', 'mexico': 'America/Mexico_City', 'cdmx': 'America/Mexico_City',
    'guadalajara': 'America/Mexico_City', 'monterrey': 'America/Monterrey', 'cancun': 'America/Cancun',
    'tijuana': 'America/Tijuana',
    // Central America & Caribbean
    'guatemala': 'America/Guatemala', 'guatemala city': 'America/Guatemala',
    'belize': 'America/Belize',
    'el salvador': 'America/El_Salvador', 'san salvador': 'America/El_Salvador',
    'honduras': 'America/Tegucigalpa', 'tegucigalpa': 'America/Tegucigalpa',
    'nicaragua': 'America/Managua', 'managua': 'America/Managua',
    'costa rica': 'America/Costa_Rica', 'san jose cr': 'America/Costa_Rica',
    'panama': 'America/Panama', 'panama city': 'America/Panama',
    'cuba': 'America/Havana', 'havana': 'America/Havana',
    'jamaica': 'America/Jamaica', 'kingston': 'America/Jamaica',
    'haiti': 'America/Port-au-Prince',
    'dominican republic': 'America/Santo_Domingo', 'santo domingo': 'America/Santo_Domingo',
    'puerto rico': 'America/Puerto_Rico', 'san juan': 'America/Puerto_Rico',
    'bahamas': 'America/Nassau', 'nassau': 'America/Nassau',
    'barbados': 'America/Barbados',
    'trinidad': 'America/Port_of_Spain', 'trinidad and tobago': 'America/Port_of_Spain',
    // South America
    'sao paulo': 'America/Sao_Paulo', 'brazil': 'America/Sao_Paulo', 'rio': 'America/Sao_Paulo',
    'rio de janeiro': 'America/Sao_Paulo', 'brasilia': 'America/Sao_Paulo', 'manaus': 'America/Manaus',
    'buenos aires': 'America/Argentina/Buenos_Aires', 'argentina': 'America/Argentina/Buenos_Aires',
    'santiago': 'America/Santiago', 'chile': 'America/Santiago',
    'bogota': 'America/Bogota', 'colombia': 'America/Bogota', 'medellin': 'America/Bogota',
    'lima': 'America/Lima', 'peru': 'America/Lima',
    'quito': 'America/Guayaquil', 'ecuador': 'America/Guayaquil', 'guayaquil': 'America/Guayaquil',
    'caracas': 'America/Caracas', 'venezuela': 'America/Caracas',
    'la paz': 'America/La_Paz', 'bolivia': 'America/La_Paz',
    'asuncion': 'America/Asuncion', 'paraguay': 'America/Asuncion',
    'montevideo': 'America/Montevideo', 'uruguay': 'America/Montevideo',
    'guyana': 'America/Guyana', 'suriname': 'America/Paramaribo',
    // Western & Northern Europe
    'london': 'Europe/London', 'uk': 'Europe/London', 'united kingdom': 'Europe/London',
    'england': 'Europe/London', 'britain': 'Europe/London', 'scotland': 'Europe/London',
    'edinburgh': 'Europe/London', 'wales': 'Europe/London', 'manchester': 'Europe/London',
    'dublin': 'Europe/Dublin', 'ireland': 'Europe/Dublin',
    'lisbon': 'Europe/Lisbon', 'portugal': 'Europe/Lisbon', 'porto': 'Europe/Lisbon',
    'madrid': 'Europe/Madrid', 'spain': 'Europe/Madrid', 'barcelona': 'Europe/Madrid',
    'paris': 'Europe/Paris', 'france': 'Europe/Paris', 'lyon': 'Europe/Paris', 'marseille': 'Europe/Paris',
    'brussels': 'Europe/Brussels', 'belgium': 'Europe/Brussels',
    'amsterdam': 'Europe/Amsterdam', 'netherlands': 'Europe/Amsterdam', 'holland': 'Europe/Amsterdam', 'rotterdam': 'Europe/Amsterdam',
    'luxembourg': 'Europe/Luxembourg',
    'berlin': 'Europe/Berlin', 'germany': 'Europe/Berlin', 'munich': 'Europe/Berlin',
    'hamburg': 'Europe/Berlin', 'frankfurt': 'Europe/Berlin', 'cologne': 'Europe/Berlin',
    'zurich': 'Europe/Zurich', 'geneva': 'Europe/Zurich', 'switzerland': 'Europe/Zurich',
    'vienna': 'Europe/Vienna', 'austria': 'Europe/Vienna',
    'rome': 'Europe/Rome', 'italy': 'Europe/Rome', 'milan': 'Europe/Rome', 'venice': 'Europe/Rome', 'naples': 'Europe/Rome',
    'monaco': 'Europe/Monaco', 'malta': 'Europe/Malta', 'valletta': 'Europe/Malta',
    'copenhagen': 'Europe/Copenhagen', 'denmark': 'Europe/Copenhagen',
    'oslo': 'Europe/Oslo', 'norway': 'Europe/Oslo',
    'stockholm': 'Europe/Stockholm', 'sweden': 'Europe/Stockholm', 'gothenburg': 'Europe/Stockholm',
    'helsinki': 'Europe/Helsinki', 'finland': 'Europe/Helsinki',
    'reykjavik': 'Atlantic/Reykjavik', 'iceland': 'Atlantic/Reykjavik',
    // Central, Southern & Eastern Europe
    'warsaw': 'Europe/Warsaw', 'poland': 'Europe/Warsaw', 'krakow': 'Europe/Warsaw',
    'prague': 'Europe/Prague', 'czechia': 'Europe/Prague', 'czech republic': 'Europe/Prague',
    'bratislava': 'Europe/Bratislava', 'slovakia': 'Europe/Bratislava',
    'budapest': 'Europe/Budapest', 'hungary': 'Europe/Budapest',
    'bucharest': 'Europe/Bucharest', 'romania': 'Europe/Bucharest',
    'sofia': 'Europe/Sofia', 'bulgaria': 'Europe/Sofia',
    'athens': 'Europe/Athens', 'greece': 'Europe/Athens', 'thessaloniki': 'Europe/Athens',
    'belgrade': 'Europe/Belgrade', 'serbia': 'Europe/Belgrade',
    'zagreb': 'Europe/Zagreb', 'croatia': 'Europe/Zagreb',
    'ljubljana': 'Europe/Ljubljana', 'slovenia': 'Europe/Ljubljana',
    'sarajevo': 'Europe/Sarajevo', 'bosnia': 'Europe/Sarajevo', 'bosnia and herzegovina': 'Europe/Sarajevo',
    'podgorica': 'Europe/Podgorica', 'montenegro': 'Europe/Podgorica',
    'skopje': 'Europe/Skopje', 'north macedonia': 'Europe/Skopje', 'macedonia': 'Europe/Skopje',
    'tirana': 'Europe/Tirane', 'albania': 'Europe/Tirane',
    'chisinau': 'Europe/Chisinau', 'moldova': 'Europe/Chisinau',
    'kyiv': 'Europe/Kyiv', 'kiev': 'Europe/Kyiv', 'ukraine': 'Europe/Kyiv', 'lviv': 'Europe/Kyiv', 'odesa': 'Europe/Kyiv',
    'minsk': 'Europe/Minsk', 'belarus': 'Europe/Minsk',
    'vilnius': 'Europe/Vilnius', 'lithuania': 'Europe/Vilnius',
    'riga': 'Europe/Riga', 'latvia': 'Europe/Riga',
    'tallinn': 'Europe/Tallinn', 'estonia': 'Europe/Tallinn',
    'nicosia': 'Asia/Nicosia', 'cyprus': 'Asia/Nicosia',
    'moscow': 'Europe/Moscow', 'russia': 'Europe/Moscow', 'saint petersburg': 'Europe/Moscow', 'st petersburg': 'Europe/Moscow',
    'yekaterinburg': 'Asia/Yekaterinburg', 'novosibirsk': 'Asia/Novosibirsk', 'vladivostok': 'Asia/Vladivostok',
    'istanbul': 'Europe/Istanbul', 'ankara': 'Europe/Istanbul', 'turkey': 'Europe/Istanbul', 'turkiye': 'Europe/Istanbul',
    // Middle East & Caucasus
    'tel aviv': 'Asia/Jerusalem', 'jerusalem': 'Asia/Jerusalem', 'haifa': 'Asia/Jerusalem', 'israel': 'Asia/Jerusalem',
    'amman': 'Asia/Amman', 'jordan': 'Asia/Amman',
    'beirut': 'Asia/Beirut', 'lebanon': 'Asia/Beirut',
    'damascus': 'Asia/Damascus', 'syria': 'Asia/Damascus',
    'baghdad': 'Asia/Baghdad', 'iraq': 'Asia/Baghdad',
    'tehran': 'Asia/Tehran', 'iran': 'Asia/Tehran',
    'riyadh': 'Asia/Riyadh', 'jeddah': 'Asia/Riyadh', 'saudi arabia': 'Asia/Riyadh', 'saudi': 'Asia/Riyadh',
    'dubai': 'Asia/Dubai', 'abu dhabi': 'Asia/Dubai', 'uae': 'Asia/Dubai', 'united arab emirates': 'Asia/Dubai',
    'doha': 'Asia/Qatar', 'qatar': 'Asia/Qatar',
    'kuwait': 'Asia/Kuwait', 'kuwait city': 'Asia/Kuwait',
    'bahrain': 'Asia/Bahrain', 'manama': 'Asia/Bahrain',
    'muscat': 'Asia/Muscat', 'oman': 'Asia/Muscat',
    'sanaa': 'Asia/Aden', 'yemen': 'Asia/Aden',
    'tbilisi': 'Asia/Tbilisi', 'georgia': 'Asia/Tbilisi',
    'yerevan': 'Asia/Yerevan', 'armenia': 'Asia/Yerevan',
    'baku': 'Asia/Baku', 'azerbaijan': 'Asia/Baku',
    // Central & South Asia
    'almaty': 'Asia/Almaty', 'astana': 'Asia/Almaty', 'kazakhstan': 'Asia/Almaty',
    'tashkent': 'Asia/Tashkent', 'uzbekistan': 'Asia/Tashkent',
    'bishkek': 'Asia/Bishkek', 'kyrgyzstan': 'Asia/Bishkek',
    'dushanbe': 'Asia/Dushanbe', 'tajikistan': 'Asia/Dushanbe',
    'ashgabat': 'Asia/Ashgabat', 'turkmenistan': 'Asia/Ashgabat',
    'kabul': 'Asia/Kabul', 'afghanistan': 'Asia/Kabul',
    'karachi': 'Asia/Karachi', 'lahore': 'Asia/Karachi', 'islamabad': 'Asia/Karachi', 'pakistan': 'Asia/Karachi',
    'mumbai': 'Asia/Kolkata', 'india': 'Asia/Kolkata', 'new delhi': 'Asia/Kolkata', 'delhi': 'Asia/Kolkata',
    'bengaluru': 'Asia/Kolkata', 'bangalore': 'Asia/Kolkata', 'chennai': 'Asia/Kolkata', 'kolkata': 'Asia/Kolkata', 'hyderabad': 'Asia/Kolkata',
    'kathmandu': 'Asia/Kathmandu', 'nepal': 'Asia/Kathmandu',
    'dhaka': 'Asia/Dhaka', 'bangladesh': 'Asia/Dhaka',
    'colombo': 'Asia/Colombo', 'sri lanka': 'Asia/Colombo',
    'thimphu': 'Asia/Thimphu', 'bhutan': 'Asia/Thimphu',
    'male': 'Indian/Maldives', 'maldives': 'Indian/Maldives',
    // Southeast & East Asia
    'yangon': 'Asia/Yangon', 'myanmar': 'Asia/Yangon', 'burma': 'Asia/Yangon',
    'bangkok': 'Asia/Bangkok', 'thailand': 'Asia/Bangkok', 'chiang mai': 'Asia/Bangkok', 'phuket': 'Asia/Bangkok',
    'hanoi': 'Asia/Ho_Chi_Minh', 'ho chi minh': 'Asia/Ho_Chi_Minh', 'ho chi minh city': 'Asia/Ho_Chi_Minh',
    'saigon': 'Asia/Ho_Chi_Minh', 'vietnam': 'Asia/Ho_Chi_Minh',
    'phnom penh': 'Asia/Phnom_Penh', 'cambodia': 'Asia/Phnom_Penh',
    'vientiane': 'Asia/Vientiane', 'laos': 'Asia/Vientiane',
    'kuala lumpur': 'Asia/Kuala_Lumpur', 'malaysia': 'Asia/Kuala_Lumpur', 'kl': 'Asia/Kuala_Lumpur', 'penang': 'Asia/Kuala_Lumpur',
    'singapore': 'Asia/Singapore',
    'brunei': 'Asia/Brunei',
    'jakarta': 'Asia/Jakarta', 'indonesia': 'Asia/Jakarta', 'bali': 'Asia/Makassar',
    'manila': 'Asia/Manila', 'philippines': 'Asia/Manila', 'cebu': 'Asia/Manila',
    'hong kong': 'Asia/Hong_Kong', 'hk': 'Asia/Hong_Kong',
    'macau': 'Asia/Macau', 'macao': 'Asia/Macau',
    'taipei': 'Asia/Taipei', 'taiwan': 'Asia/Taipei',
    'shanghai': 'Asia/Shanghai', 'beijing': 'Asia/Shanghai', 'china': 'Asia/Shanghai',
    'shenzhen': 'Asia/Shanghai', 'guangzhou': 'Asia/Shanghai', 'chengdu': 'Asia/Shanghai',
    'ulaanbaatar': 'Asia/Ulaanbaatar', 'mongolia': 'Asia/Ulaanbaatar',
    'tokyo': 'Asia/Tokyo', 'japan': 'Asia/Tokyo', 'osaka': 'Asia/Tokyo', 'kyoto': 'Asia/Tokyo',
    'seoul': 'Asia/Seoul', 'korea': 'Asia/Seoul', 'south korea': 'Asia/Seoul', 'busan': 'Asia/Seoul',
    'pyongyang': 'Asia/Pyongyang', 'north korea': 'Asia/Pyongyang',
    // Oceania
    'sydney': 'Australia/Sydney', 'australia': 'Australia/Sydney', 'melbourne': 'Australia/Melbourne',
    'brisbane': 'Australia/Brisbane', 'perth': 'Australia/Perth', 'adelaide': 'Australia/Adelaide',
    'darwin': 'Australia/Darwin', 'canberra': 'Australia/Sydney',
    'auckland': 'Pacific/Auckland', 'wellington': 'Pacific/Auckland', 'new zealand': 'Pacific/Auckland', 'nz': 'Pacific/Auckland',
    'fiji': 'Pacific/Fiji', 'suva': 'Pacific/Fiji',
    'port moresby': 'Pacific/Port_Moresby', 'papua new guinea': 'Pacific/Port_Moresby',
    'samoa': 'Pacific/Apia', 'tahiti': 'Pacific/Tahiti', 'guam': 'Pacific/Guam',
    // Africa
    'cairo': 'Africa/Cairo', 'egypt': 'Africa/Cairo', 'alexandria': 'Africa/Cairo',
    'casablanca': 'Africa/Casablanca', 'rabat': 'Africa/Casablanca', 'marrakech': 'Africa/Casablanca', 'morocco': 'Africa/Casablanca',
    'tunis': 'Africa/Tunis', 'tunisia': 'Africa/Tunis',
    'algiers': 'Africa/Algiers', 'algeria': 'Africa/Algiers',
    'tripoli': 'Africa/Tripoli', 'libya': 'Africa/Tripoli',
    'khartoum': 'Africa/Khartoum', 'sudan': 'Africa/Khartoum',
    'lagos': 'Africa/Lagos', 'abuja': 'Africa/Lagos', 'nigeria': 'Africa/Lagos',
    'accra': 'Africa/Accra', 'ghana': 'Africa/Accra',
    'dakar': 'Africa/Dakar', 'senegal': 'Africa/Dakar',
    'abidjan': 'Africa/Abidjan', 'ivory coast': 'Africa/Abidjan',
    'nairobi': 'Africa/Nairobi', 'kenya': 'Africa/Nairobi',
    'addis ababa': 'Africa/Addis_Ababa', 'ethiopia': 'Africa/Addis_Ababa',
    'dar es salaam': 'Africa/Dar_es_Salaam', 'tanzania': 'Africa/Dar_es_Salaam',
    'kampala': 'Africa/Kampala', 'uganda': 'Africa/Kampala',
    'kigali': 'Africa/Kigali', 'rwanda': 'Africa/Kigali',
    'kinshasa': 'Africa/Kinshasa', 'drc': 'Africa/Kinshasa',
    'luanda': 'Africa/Luanda', 'angola': 'Africa/Luanda',
    'lusaka': 'Africa/Lusaka', 'zambia': 'Africa/Lusaka',
    'harare': 'Africa/Harare', 'zimbabwe': 'Africa/Harare',
    'gaborone': 'Africa/Gaborone', 'botswana': 'Africa/Gaborone',
    'windhoek': 'Africa/Windhoek', 'namibia': 'Africa/Windhoek',
    'maputo': 'Africa/Maputo', 'mozambique': 'Africa/Maputo',
    'antananarivo': 'Indian/Antananarivo', 'madagascar': 'Indian/Antananarivo',
    'port louis': 'Indian/Mauritius', 'mauritius': 'Indian/Mauritius',
    'cape town': 'Africa/Johannesburg', 'south africa': 'Africa/Johannesburg',
    'johannesburg': 'Africa/Johannesburg', 'durban': 'Africa/Johannesburg', 'pretoria': 'Africa/Johannesburg',
    // UTC / GMT aliases
    'utc': 'UTC', 'gmt': 'UTC', 'zulu': 'UTC'
};

function resolveTimezone(location) {
    return TIMEZONE_MAP[location.toLowerCase().trim()] ?? location.trim();
}

// Unit conversion table
const UNIT_MAP = {
    // Length
    km: { type: 'length', toBase: v => v * 1000 },
    kilometer: { type: 'length', toBase: v => v * 1000 },
    kilometers: { type: 'length', toBase: v => v * 1000 },
    m: { type: 'length', toBase: v => v },
    meter: { type: 'length', toBase: v => v },
    meters: { type: 'length', toBase: v => v },
    cm: { type: 'length', toBase: v => v / 100 },
    centimeter: { type: 'length', toBase: v => v / 100 },
    centimeters: { type: 'length', toBase: v => v / 100 },
    mm: { type: 'length', toBase: v => v / 1000 },
    millimeter: { type: 'length', toBase: v => v / 1000 },
    millimeters: { type: 'length', toBase: v => v / 1000 },
    mile: { type: 'length', toBase: v => v * 1609.344 },
    miles: { type: 'length', toBase: v => v * 1609.344 },
    mi: { type: 'length', toBase: v => v * 1609.344 },
    yard: { type: 'length', toBase: v => v * 0.9144 },
    yards: { type: 'length', toBase: v => v * 0.9144 },
    yd: { type: 'length', toBase: v => v * 0.9144 },
    foot: { type: 'length', toBase: v => v * 0.3048 },
    feet: { type: 'length', toBase: v => v * 0.3048 },
    ft: { type: 'length', toBase: v => v * 0.3048 },
    inch: { type: 'length', toBase: v => v * 0.0254 },
    inches: { type: 'length', toBase: v => v * 0.0254 },
    in: { type: 'length', toBase: v => v * 0.0254 },
    // Weight
    kg: { type: 'weight', toBase: v => v },
    kilogram: { type: 'weight', toBase: v => v },
    kilograms: { type: 'weight', toBase: v => v },
    g: { type: 'weight', toBase: v => v / 1000 },
    gram: { type: 'weight', toBase: v => v / 1000 },
    grams: { type: 'weight', toBase: v => v / 1000 },
    lb: { type: 'weight', toBase: v => v * 0.453592 },
    lbs: { type: 'weight', toBase: v => v * 0.453592 },
    pound: { type: 'weight', toBase: v => v * 0.453592 },
    pounds: { type: 'weight', toBase: v => v * 0.453592 },
    oz: { type: 'weight', toBase: v => v * 0.0283495 },
    ounce: { type: 'weight', toBase: v => v * 0.0283495 },
    ounces: { type: 'weight', toBase: v => v * 0.0283495 },
    tonne: { type: 'weight', toBase: v => v * 1000 },
    tonnes: { type: 'weight', toBase: v => v * 1000 },
    ton: { type: 'weight', toBase: v => v * 907.185 },  // short ton
    tons: { type: 'weight', toBase: v => v * 907.185 },
    // Temperature (special-cased in params)
    celsius: { type: 'temperature', toBase: v => v },
    c: { type: 'temperature', toBase: v => v },
    fahrenheit: { type: 'temperature', toBase: v => v },
    f: { type: 'temperature', toBase: v => v },
    kelvin: { type: 'temperature', toBase: v => v },
    k: { type: 'temperature', toBase: v => v },
    // Volume
    l: { type: 'volume', toBase: v => v },
    liter: { type: 'volume', toBase: v => v },
    liters: { type: 'volume', toBase: v => v },
    litre: { type: 'volume', toBase: v => v },
    litres: { type: 'volume', toBase: v => v },
    ml: { type: 'volume', toBase: v => v / 1000 },
    milliliter: { type: 'volume', toBase: v => v / 1000 },
    milliliters: { type: 'volume', toBase: v => v / 1000 },
    gallon: { type: 'volume', toBase: v => v * 3.78541 },
    gallons: { type: 'volume', toBase: v => v * 3.78541 },
    gal: { type: 'volume', toBase: v => v * 3.78541 },
    pint: { type: 'volume', toBase: v => v * 0.473176 },
    pints: { type: 'volume', toBase: v => v * 0.473176 },
    pt: { type: 'volume', toBase: v => v * 0.473176 },
    cup: { type: 'volume', toBase: v => v * 0.236588 },
    cups: { type: 'volume', toBase: v => v * 0.236588 },
    // Speed
    'km/h': { type: 'speed', toBase: v => v },
    'kph': { type: 'speed', toBase: v => v },
    'mph': { type: 'speed', toBase: v => v * 1.60934 },
    'mps': { type: 'speed', toBase: v => v * 3.6 },
    'knot': { type: 'speed', toBase: v => v * 1.852 },
    'knots': { type: 'speed', toBase: v => v * 1.852 },
    // Digital storage
    'b': { type: 'storage', toBase: v => v },
    'byte': { type: 'storage', toBase: v => v },
    'bytes': { type: 'storage', toBase: v => v },
    'kb': { type: 'storage', toBase: v => v * 1024 },
    'kilobyte': { type: 'storage', toBase: v => v * 1024 },
    'kilobytes': { type: 'storage', toBase: v => v * 1024 },
    'mb': { type: 'storage', toBase: v => v * 1024 ** 2 },
    'megabyte': { type: 'storage', toBase: v => v * 1024 ** 2 },
    'megabytes': { type: 'storage', toBase: v => v * 1024 ** 2 },
    'gb': { type: 'storage', toBase: v => v * 1024 ** 3 },
    'gigabyte': { type: 'storage', toBase: v => v * 1024 ** 3 },
    'gigabytes': { type: 'storage', toBase: v => v * 1024 ** 3 },
    'tb': { type: 'storage', toBase: v => v * 1024 ** 4 },
    'terabyte': { type: 'storage', toBase: v => v * 1024 ** 4 },
    'terabytes': { type: 'storage', toBase: v => v * 1024 ** 4 },
};

function resolveUnit(str) {
    return UNIT_MAP[str.trim().toLowerCase()] ?? null;
}
function cleanTail(str) {
    return str.replace(/[?!.,;:]+$/, '').trim();
}

function safeInt(str, defaultVal, min, max) {
    const n = parseInt(str ?? '', 10);
    const val = isNaN(n) ? defaultVal : n;
    if (min !== undefined && val < min) return min;
    if (max !== undefined && val > max) return max;
    return val;
}

const SAFE_MATH_FUNCS = Object.freeze({
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    asin: Math.asin,
    acos: Math.acos,
    atan: Math.atan,
    sinh: Math.sinh,
    cosh: Math.cosh,
    tanh: Math.tanh,
    sqrt: Math.sqrt,
    cbrt: Math.cbrt,
    abs: Math.abs,
    exp: Math.exp,
    log: Math.log,
    ln: Math.log,
    log2: Math.log2,
    log10: Math.log10,
    pow: Math.pow,
    sign: Math.sign
});

const PRIVATE_HOST_RE = /^(localhost|.*\.localhost|127\..*|10\..*|192\.168\..*|169\.254\..*|172\.(1[6-9]|2\d|3[01])\..*|0\.0\.0\.0|\[?::1\]?|\[?fe80:.*|\[?fc.*|\[?fd.*)$/i;

/**
 * Validate that a URL uses http/https and does not target local/private/metadata addresses.
 */
function validatePublicHttpUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        throw new Error('URL is required');
    }
    let parsed;
    try {
        parsed = new URL(rawUrl.trim());
    } catch (_) {
        throw new Error('Invalid URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only http and https URLs are allowed');
    }
    if (PRIVATE_HOST_RE.test(parsed.hostname)) {
        throw new Error('Requests to local or private addresses are blocked');
    }
    return parsed.href;
}

function tokenizeMathExpr(src, allowedVars) {
    const tokens = [];
    let i = 0;
    const len = src.length;
    while (i < len) {
        const ch = src[i];
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
            i++;
            continue;
        }
        if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && src[i + 1] >= '0' && src[i + 1] <= '9')) {
            const start = i;
            let hasDot = false;
            while (i < len) {
                const c = src[i];
                if (c >= '0' && c <= '9') {
                    i++;
                } else if (c === '.' && !hasDot) {
                    hasDot = true;
                    i++;
                } else {
                    break;
                }
            }
            if (i < len && (src[i] === 'e' || src[i] === 'E')) {
                const next = src[i + 1];
                const after = src[i + 2];
                const isExp = (next >= '0' && next <= '9') ||
                    ((next === '+' || next === '-') && after >= '0' && after <= '9');
                if (isExp) {
                    i++;
                    if (src[i] === '+' || src[i] === '-') i++;
                    while (i < len && src[i] >= '0' && src[i] <= '9') i++;
                }
            }
            const num = Number(src.slice(start, i));
            if (!Number.isFinite(num)) throw new Error('Invalid number literal');
            tokens.push({ type: 'num', value: num });
            continue;
        }
        if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
            const start = i;
            i++;
            while (i < len && ((src[i] >= 'a' && src[i] <= 'z') || (src[i] >= 'A' && src[i] <= 'Z') || (src[i] >= '0' && src[i] <= '9') || src[i] === '_')) {
                i++;
            }
            const id = src.slice(start, i);
            if (!allowedVars.has(id) && id.toLowerCase() !== 'pi' && id !== 'e' && !Object.prototype.hasOwnProperty.call(SAFE_MATH_FUNCS, id)) {
                throw new Error(`Disallowed identifier in expression: ${id}`);
            }
            tokens.push({ type: 'id', value: id });
            continue;
        }
        if (ch === '*' && src[i + 1] === '*') {
            tokens.push({ type: 'op', value: '**' });
            i += 2;
            continue;
        }
        if (ch === '^') {
            tokens.push({ type: 'op', value: '**' });
            i++;
            continue;
        }
        if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%' || ch === '(' || ch === ')' || ch === ',') {
            tokens.push({ type: ch === '(' || ch === ')' || ch === ',' ? ch : 'op', value: ch });
            i++;
            continue;
        }
        throw new Error(`Unexpected character in expression: ${ch}`);
    }
    return tokens;
}

/**
 * Compile a restricted mathematical expression into a pure evaluation function
 * without using Function/eval.
 */
function compileMathExpr(expr, argNames = []) {
    if (typeof expr !== 'string' || expr.length === 0 || expr.length > 500) {
        throw new Error('Expression is empty or too long');
    }
    const allowedVars = new Set(argNames);
    const tokens = tokenizeMathExpr(expr, allowedVars);
    if (tokens.length === 0) throw new Error('Invalid expression');

    let pos = 0;
    let depth = 0;
    const MAX_DEPTH = 64;

    const peek = () => tokens[pos] || null;
    const consume = () => tokens[pos++];

    function parseExpr() {
        let left = parseMulDiv();
        while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
            const op = consume().value;
            const right = parseMulDiv();
            const l = left;
            left = op === '+' ? (env) => l(env) + right(env) : (env) => l(env) - right(env);
        }
        return left;
    }

    function parseMulDiv() {
        let left = parseUnary();
        while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
            const op = consume().value;
            const right = parseUnary();
            const l = left;
            if (op === '*') left = (env) => l(env) * right(env);
            else if (op === '/') left = (env) => l(env) / right(env);
            else left = (env) => l(env) % right(env);
        }
        return left;
    }

    function parseUnary() {
        if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
            const op = consume().value;
            const inner = parseUnary();
            return op === '-' ? (env) => -inner(env) : inner;
        }
        return parsePower();
    }

    function parsePower() {
        const base = parsePrimary();
        if (peek()?.type === 'op' && peek().value === '**') {
            consume();
            const exp = parseUnary();
            return (env) => Math.pow(base(env), exp(env));
        }
        return base;
    }

    function parsePrimary() {
        if (++depth > MAX_DEPTH) throw new Error('Expression nesting depth exceeded');
        try {
            const tok = peek();
            if (!tok) throw new Error('Unexpected end of expression');
            if (tok.type === 'num') {
                consume();
                const val = tok.value;
                return () => val;
            }
            if (tok.type === '(') {
                consume();
                const inner = parseExpr();
                if (peek()?.type !== ')') throw new Error('Missing closing parenthesis');
                consume();
                return inner;
            }
            if (tok.type === 'id') {
                consume();
                const id = tok.value;
                if (peek()?.type === '(') {
                    if (!Object.prototype.hasOwnProperty.call(SAFE_MATH_FUNCS, id)) {
                        throw new Error(`Unknown function: ${id}`);
                    }
                    const fn = SAFE_MATH_FUNCS[id];
                    consume();
                    const args = [parseExpr()];
                    while (peek()?.type === ',') {
                        consume();
                        if (args.length >= 2) throw new Error(`Too many arguments to ${id}`);
                        args.push(parseExpr());
                    }
                    if (peek()?.type !== ')') throw new Error('Missing closing parenthesis in call');
                    consume();
                    if (id === 'pow') {
                        if (args.length !== 2) throw new Error('pow requires 2 arguments');
                        const [a0, a1] = args;
                        return (env) => fn(a0(env), a1(env));
                    }
                    if (args.length !== 1) throw new Error(`${id} requires 1 argument`);
                    const [a0] = args;
                    return (env) => fn(a0(env));
                }
                if (allowedVars.has(id)) return (env) => env[id];
                if (id.toLowerCase() === 'pi') return () => Math.PI;
                if (id === 'e') return () => Math.E;
                throw new Error(`Invalid identifier: ${id}`);
            }
            throw new Error(`Unexpected token: ${tok.value}`);
        } finally {
            depth--;
        }
    }

    const ast = parseExpr();
    if (pos !== tokens.length) throw new Error(`Unexpected trailing token: ${tokens[pos].value}`);

    return (...values) => {
        const env = Object.create(null);
        for (let idx = 0; idx < argNames.length; idx++) {
            env[argNames[idx]] = values[idx];
        }
        return ast(env);
    };
}

function evalMath(expr) {
    if (typeof expr !== 'string' || expr.length === 0 || expr.length > 500) {
        throw new Error('Expression is empty or too long');
    }
    const normalized = expr
        .replace(/\bmod\b/gi, '%')
        .replace(/\bx\b/gi, '*');
    return compileMathExpr(normalized, [])();
}




const RULES_PART1 = [
    // HELP
    {
        tool: 'help',
        description: 'Lists all available tools and their usage examples.',
        examples: ['show commands', 'show commands weather', 'list all tools', 'show me all commands'],
        patterns: [
            /^show commands?(?:\s+(\w+))?\??$/i,
            /^show (?:me )?(?:all )?commands?(?:\s+for\s+(\w+))?\??$/i,
            /^show (?:me )?(?:all )?tools?(?:\s+for\s+(\w+))?\??$/i,
            /^list (?:all )?(?:commands?|tools?)(?:\s+(\w+))?\??$/i,
        ],
        params: m => {
            const toolName = m[1]?.toLowerCase().trim() ?? null;
            return { toolName }; // Handled specially by router
        },
    },

    // FETCH PAGE
    {
        tool: 'fetch_page',
        description: 'Fetches the content of a specific webpage or URL.',
        examples: ['fetch page https://example.com', 'read url https://github.com', 'get webpage content https://news.ycombinator.com'],
        patterns: [
            /^(?:fetch|read|get)\s+(?:page|url|webpage(?: content)?|content)\s+(https?:\/\/[^\s]+)$/i,
            /^(?:fetch|read|get)\s+(https?:\/\/[^\s]+)$/i,
        ],
        params: m => ({ url: m[1] }),
    },

    // CALCULATOR
    {
        tool: 'calculator',
        description: 'Evaluates arithmetic expressions.',
        examples: ['what is 12 * 34', 'calculate 100 / 4 + 7', '2^10', '500 mod 3'],
        patterns: [
            /^(?:what(?:'s| is) )?(?:calculate |compute |eval(?:uate)? )?(-?[\d.]+\s*[+\-*/^%]\s*.+)$/i,
            /^(?:calculate|compute|eval(?:uate)?)\s+(.+)$/i,
            /^(-?[\d.]+\s*(?:[+\-*/^%]|mod|x)\s*[\d.].*)$/i,
        ],
        params: m => {
            const expr = cleanTail(m[1]);
            const result = evalMath(expr);
            if (typeof result !== 'number' || !isFinite(result)) throw new Error('Invalid expression');
            return { expression: expr, result };
        },
    },

    // WEATHER
    {
        tool: 'weather',
        description: 'Fetches weather or forecast for a location.',
        examples: ['weather in Tokyo', "what's the forecast for Paris", 'temperature in Berlin', 'Tokyo weather'],
        patterns: [
            /^(?:what(?:'s| is)(?: the)?)?\s*weather(?:\s+like)?(?:\s+(?:in|at|for))?\s+(.+)/i,
            /^(?:what(?:'s| is)(?: the)?)?\s*(?:forecast|temperature|temp)(?:\s+(?:in|at|for))?\s+(.+)/i,
            /^how(?:'s| is)(?: the)? weather(?:\s+(?:in|at|for))?\s+(.+)/i,
            /^(?:is it|will it be)\s+(?:rain|snow|cold|hot|warm)\w*(?:\s+(?:in|at|for))?\s+(.+)/i,
            /^(.+)\s+weather\??$/i,
        ],
        params: m => ({ location: cleanTail(m[1]) }),
    },

    // TIME
    {
        tool: 'time',
        description: 'Gets the current time in a specific location.',
        examples: ['what time is it in London', 'current time in Tokyo', 'time in New York', 'London time'],
        patterns: [
            /^(?:what(?:'s| is)(?: the)?)?\s*(?:local\s+)?time\s+(?:in|at|for)\s+(.+)/i,
            /^what time is it(?:\s+(?:in|at|for|over in))\s+(.+)/i,
            /^current time\s+(?:in|at|for)\s+(.+)/i,
            /^(.+)\s+time\??$/i,
        ],
        params: m => ({ timezone: resolveTimezone(cleanTail(m[1])) }),
    },

    // DATE
    {
        tool: 'date',
        description: "Gets today's date or current local time.",
        examples: ["what's the date", 'what day is it', 'what time is it', "today's date"],
        patterns: [
            /^(?:what(?:'s| is)(?: the| today's)?)?\s*(?:date|day)(?: today)?\??$/i,
            /^(?:today(?:'s)?|current)\s+date\??$/i,
            /^what day is (?:it|today)\??$/i,
            /^what time is it\??$/i,
        ],
        params: () => ({ action: 'now' }),
    },

    {
        tool: 'currency',
        description: 'Converts an amount between currencies.',
        examples: ['100 USD to EUR', 'convert $50 to pounds', '200 euros in dollars'],
        patterns: [
            /^(?:how much is |convert )?([€£¥₪₹₩₺₽$]|R\$)\s*(\d+(?:[.,]\d+)?)\s+(?:in|to|into)\s+([A-Za-z]{2,20}(?:\s+[A-Za-z]+)?)/i,
            /^(?:how much is |convert )?(\d+(?:[.,]\d+)?)\s+([A-Za-z]{2,20}(?:\s+[A-Za-z]+)?)\s+(?:in|to|into)\s+([A-Za-z]{2,20}(?:\s+[A-Za-z]+)?)/i,
        ],
        params: m => {
            const isSymbolForm = /^[€£¥₪₹₩₺₽$]|^R\$/i.test(m[1]);
            const amountStr = isSymbolForm ? m[2] : m[1];
            const fromStr = isSymbolForm ? m[1] : m[2];
            const toStr = m[3];

            const from = resolveCurrency(fromStr);
            const to = resolveCurrency(toStr);

            if (!from || !to) {
                throw new Error("Unknown currency");
            }

            return {
                amount: parseFloat(amountStr.replace(',', '.')),
                from,
                to,
            };
        },
    },
];




const RULES_MAIN = [
    ...RULES_PART1,
    // DICE / COIN
    {
        tool: 'random',
        description: 'Rolls dice or flips a coin.',
        examples: ['roll a die', 'flip a coin', 'roll 2d6', 'roll d20', 'random number 1 to 100'],
        patterns: [
            /^(?:roll|throw)(?: a?n?)? ?(\d+)?d(\d+)\b/i,
            /^(?:roll|throw)(?: a)? di(?:e|ce)\b/i,
            /^flip(?: a)? coin\b/i,
            /^(?:random|rand)\s+(?:number\s+)?(?:between\s+)?(\d+)\s+(?:to|and|-)\s+(\d+)\b/i,
            /^(?:random|rand)\s+(?:number\s+)?(?:from\s+)?(\d+)\s+(?:to|and|-)\s+(\d+)\b/i,
        ],
        params: m => {
            const full = m[0];
            if (/coin/i.test(full)) return { mode: 'coin' };
            if (/random|rand/i.test(full)) {
                return { mode: 'range', min: safeInt(m[1], 1), max: safeInt(m[2], 100) };
            }
            // Dice
            const count = safeInt(m[1], 1, 1, 100);
            const sides = safeInt(m[2], 6, 2, 1000);
            return { mode: 'dice', count, sides };
        },
    },

    // IP LOOKUP
    {
        tool: 'ip',
        description: "Looks up info about an IP address, or returns the user's own IP.",
        examples: ['what is my ip', 'lookup ip 8.8.8.8', 'ip info 1.1.1.1'],
        patterns: [
            /^(?:what(?:'s| is) my ip(?: address)?|my ip|show my ip)\??$/i,
            /^(?:ip|lookup ip|ip info|ip lookup|whois)\s+([\d.]{7,15}|[0-9a-f:]{3,39})\b/i,
        ],
        params: m => ({
            target: m[1]?.trim() ?? 'self',
        }),
    },

    // LOCATION
    {
        tool: 'location',
        description: "Detects the user's geographic location.",
        examples: ['where am I', 'my location', 'find my location'],
        patterns: [
            /^(?:where am i(?:\s+located)?|my location|current location|locate me|find my location|show my location|what is my location)\??$/i,
        ],
        params: () => ({}),
    },

    // CLIPBOARD
    {
        tool: 'clipboard',
        description: "Reads the user's clipboard.",
        examples: ['read clipboard', 'what is in my clipboard'],
        patterns: [
            /^(?:read|get|check|show|paste)(?: me)?(?: my)? clipboard(?:\s+please)?\??$/i,
            /^what(?:'s| is) in(?: my)? clipboard\??$/i,
            /^clipboard\??$/i,
        ],
        params: () => ({}),
    },

    // WEB SEARCH
    {
        tool: 'websearch',
        description: 'Searches the web (DuckDuckGo fallback).',
        examples: ['search for TypeScript tutorials', 'look up climate change', 'google best pizza NYC', 'duckduckgo latest news', 'search the web for artificial intelligence'],
        patterns: [
            /^(?:search(?: the web| web)?(?: for)?|look up|google|bing|duckduckgo|ddg|find updates on|search on (?:google|duckduckgo|bing) for)\s+(.+)/i,
        ],
        params: m => ({ query: cleanTail(m[1]) }),
    },

    // WIKIPEDIA
    {
        tool: 'wikipedia',
        description: 'Fetches a Wikipedia summary for a topic.',
        examples: ['tell me about black holes', 'explain quantum entanglement', 'who is Ada Lovelace'],
        patterns: [
            /^(?:tell me about|explain|define) (.+)/i,
            /^(?:wiki|wikipedia)(?::| for| about)? (.+)/i,
            /^(?:what|who) (?:is|are|was|were) (?!your|this|that|it\b)(.+)/i,
        ],
        params: m => ({ query: cleanTail(m[1]) }),
    },

    // GAME
    {
        tool: 'start_game',
        description: 'Starts a game of Chess or Checkers in the chat.',
        examples: ['let\'s play chess', 'start a game of checkers', 'play chess', 'chess game please', 'can we play chess', 'checkers please'],
        patterns: [
            /^(?:let'?s\s+|can\s+(?:we|you)\s+|could\s+(?:we|you)\s+|would\s+you\s+like\s+to\s+|how\s+about\s+a\s+|i\s+want\s+to\s+|i'd\s+like\s+to\s+)?(?:play|start|launch|open)?\s*(?:a\s+)?(?:game\s+of\s+)?(chess|checkers)(?:\s+game)?(?:\s+please|\s+now|\s+with\s+me)?\??$/i,
            /^(?:play|start|new|open|launch)\s+(?:a\s+)?(?:game\s+of\s+)?(chess|checkers)\b/i,
            /^(chess|checkers)\s+(?:game|please|now)\b/i,
            /^(chess|checkers)$/i,
        ],
        params: m => ({ game: (m[1] || m[2] || '').toLowerCase(), ai_color: 'black' }),
    },
];




const RULES_PART2 = [
    // CONVERT
    {
        tool: 'convert',
        description: 'Converts units like length, weight, volume, speed, and digital storage.',
        examples: ['convert 5 km to miles', '100 fahrenheit to celsius', 'how many MB is 2 GB'],
        patterns: [
            /^(?:convert )?(\d+(?:\.\d+)?)\s*([a-zA-Z/]+)\s+(?:to|in(?:to)?)\s+([a-zA-Z/]+)$/i,
            /^(?:how many )?([a-zA-Z/]+)(?: is| are| in) (\d+(?:\.\d+)?)\s*([a-zA-Z/]+)\??$/i,
        ],
        params: m => {
            let val, fromStr, toStr;
            if (m[2] && m[3] && !m[0].toLowerCase().startsWith('how')) {
                val = m[1]; fromStr = m[2]; toStr = m[3];
            } else {
                toStr = m[1]; val = m[2]; fromStr = m[3];
            }
            const TEMP_UNITS = new Set(['celsius','fahrenheit','kelvin','c','f','k']);
            const fromOk = resolveUnit(fromStr) || TEMP_UNITS.has(fromStr.toLowerCase());
            const toOk = resolveUnit(toStr) || TEMP_UNITS.has(toStr.toLowerCase());
            if (!fromOk) throw new Error(`Unknown unit: ${fromStr}`);
            if (!toOk) throw new Error(`Unknown unit: ${toStr}`);
            return {
                amount: parseFloat(val),
                from: fromStr,
                to: toStr
            };
        },
    },

    // UUID
    {
        tool: 'uuid',
        description: 'Generates one or more UUIDs.',
        examples: ['generate a uuid', 'create 5 uuids', 'random uuid'],
        patterns: [
            /(?:generate|create|make|give me)(?: a)?(?: (\d+))? uuids?/i,
            /^(\d+) uuids?$/i,
            /^random uuids?$/i,
        ],
        params: m => ({ count: safeInt(m[1] ?? m[2], 1, 1, 20) }),
    },

    // PASSWORD
    {
        tool: 'password',
        description: 'Generates a random secure password.',
        examples: ['generate a password', 'create a 24-character password', 'password no symbols'],
        patterns: [
            /(?:generate|create|make|give me).+passwords?/i,
            /^(?:random )?passwords?.*$/i,
        ],
        params: m => {
            const full = m[0];
            const lenMatch = full.match(/(\d+)\s*[-\s]?(?:char|character|length|long)/i);
            const countMatch = full.match(/(\d+)\s+passwords?/i);
            return {
                length: safeInt(lenMatch?.[1], 16, 6, 128),
                count: safeInt(countMatch?.[1], 1, 1, 10),
                symbols: !/no[\s-]?symbols?/i.test(full),
                uppercase: !/no[\s-]?upper(?:case)?/i.test(full),
                digits: !/no[\s-]?(?:digit|number)s?/i.test(full),
            };
        },
    },

    // TIMER
    {
        tool: 'timer',
        description: 'Sets a countdown timer.',
        examples: ['set a timer for 10 minutes', 'start a 30-second timer', 'timer for 1.5 hours', '10 minute timer'],
        patterns: [
            /^(?:set|start|create)?\s*(?:a\s+)?(?:timer|countdown)(?:\s+for)?\s+(\d+(?:\.\d+)?)\s*(hour|hr|h|minute|min|m|second|sec|s)s?\b/i,
            /^(\d+(?:\.\d+)?)\s*(hour|hr|h|minute|min|m|second|sec|s)s?\s+(?:timer|countdown)\b/i,
            /^(?:remind me in)\s+(\d+(?:\.\d+)?)\s*(hour|hr|h|minute|min|m|second|sec|s)s?\b/i,
            /^(?:set|start|create)?\s*(?:a\s+)?(\d+(?:\.\d+)?)\s*[-\s]?(hour|hr|h|minute|min|m|second|sec|s)s?\s+(?:timer|countdown)\b/i,
        ],
        params: m => {
            const v = parseFloat(m[1]), u = m[2].toLowerCase();
            const seconds = /^h/.test(u) ? v * 3600 : /^m/.test(u) ? v * 60 : v;
            return { seconds: Math.round(seconds), label: `Timer (${m[1]} ${m[2]})` };
        },
    },

    // COUNTDOWN
    {
        tool: 'countdown',
        description: 'Counts down days until a specific date or event.',
        examples: ['how many days until Christmas', 'countdown to New Year', 'days until July 4'],
        patterns: [
            /(?:how (?:many|long) (?:days? )?(?:until|till|to|before))\s+(.+)/i,
            /(?:countdown to|days? until|days? till)\s+(.+)/i,
        ],
        params: m => ({ target: cleanTail(m[1]) }),
    },

    // BASE64
    {
        tool: 'base64',
        description: 'Encodes or decodes a Base64 string.',
        examples: ['base64 encode hello world', 'decode base64 aGVsbG8=', 'base64 decode SGVsbG8gV29ybGQ='],
        patterns: [
            /^base64 (?:en)?code (.+)/i,
            /^base64 decode (.+)/i,
            /^(?:encode|decode) (?:in |to |from )?base64[:\s]+(.+)/i,
        ],
        params: m => {
            const full = m[0];
            const mode = /decode/i.test(full) ? 'decode' : 'encode';
            return { mode, value: m[1].trim() };
        },
    },

    // COLOR
    {
        tool: 'color',
        description: 'Converts between color formats (hex, rgb, hsl) or looks up a color.',
        examples: ['color #ff5733', 'rgb 255 87 51', 'what color is #00bcd4', 'convert #3498db to rgb'],
        patterns: [
            /^(?:color|colour)\s+(#[0-9a-f]{3,8})\b/i,
            /^(?:(?:color|colour)\s+)?(?:rgb\s*)?\(?(\d{1,3})[,\s]+(\d{1,3})[,\s]+(\d{1,3})\)?/i,
            /^(?:what (?:color|colour) is|convert color)\s+(#[0-9a-f]{3,8})\b/i,
            /^(?:convert (?:(?:color|colour)\s*)?)?#([0-9a-f]{3,8})\s*(?:to |in )?(rgb|hsl|hsv|cmyk)/i,
        ],
        params: m => {
            const full = m[0];
            if (/\d{1,3}[,\s]+\d{1,3}[,\s]+\d{1,3}/.test(full) && !/#/.test(m[1] ?? '')) {
                return { mode: 'rgb', r: parseInt(m[1]), g: parseInt(m[2]), b: parseInt(m[3]) };
            }
            return { mode: 'hex', hex: (m[1] ?? '').replace('#', '') };
        },
    },
];






// Combine all rules properly. To avoid duplicates since I put some in rules.js and some in rules-part2.js
const uniqueRules = new Map();
RULES_MAIN.forEach(r => uniqueRules.set(r.tool, r));
RULES_PART2.forEach(r => uniqueRules.set(r.tool, r));
const ALL_RULES = Array.from(uniqueRules.values());

class ToolTriggerHandler {
    match(input) {
        if (!input) return null;
        const text = input.trim();
        if (text.length < 2) return null;

        for (let i = 0; i < ALL_RULES.length; i++) {
            const rule = ALL_RULES[i];
            for (let j = 0; j < rule.patterns.length; j++) {
                const pattern = rule.patterns[j];
                const m = text.match(pattern);
                if (m) {
                    try {
                        return { tool: rule.tool, params: rule.params(m) };
                    } catch (e) {
                        console.warn(`[ToolTriggerHandler] param error for tool "${rule.tool}":`, e.message);
                    }
                }
            }
        }
        return null;
    }

    matchAll(input) {
        const text = (input ?? '').trim();
        const results = [];

        for (let i = 0; i < ALL_RULES.length; i++) {
            const rule = ALL_RULES[i];
            for (let j = 0; j < rule.patterns.length; j++) {
                const pattern = rule.patterns[j];
                const m = text.match(pattern);
                if (m) {
                    try {
                        results.push({ tool: rule.tool, params: rule.params(m) });
                    } catch (_) { }
                }
            }
        }
        return results;
    }

    describe(toolName) {
        const rules = toolName
            ? ALL_RULES.filter(r => r.tool === toolName.toLowerCase())
            : ALL_RULES;
        if (toolName && !rules.length) return `Unknown tool: "${toolName}"`;
        return rules.map(r =>
            `?"  ${r.tool.padEnd(12)} ${r.description}\n` +
            `   Examples: ${r.examples.map(e => `"${e}"`).join('  |  ')}`
        ).join('\n\n');
    }

    get tools() {
        return [...new Set(ALL_RULES.map(r => r.tool))];
    }
}

const toolRouter = new ToolTriggerHandler();

  global.JAMES_TOOL_ROUTER = { toolRouter, ALL_RULES };
})(typeof window !== 'undefined' ? window : globalThis);
