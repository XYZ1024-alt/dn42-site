package geo

import (
	"strings"

	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

type geoRef struct {
	city        string
	country     string
	countryCode string
	lat         float64
	lon         float64
}

// countryCentroids provides representative coordinates and canonical English names
// for ISO-3166 alpha-2 country/region codes used across DN42 nodes and IPDB lookups.
var countryCentroids = map[string]geoRef{
	"AE": {country: "United Arab Emirates", countryCode: "AE", lat: 25.2048, lon: 55.2708},
	"AO": {country: "Angola", countryCode: "AO", lat: -8.8390, lon: 13.2894},
	"AQ": {country: "Antarctica", countryCode: "AQ", lat: -75.2509, lon: -0.0714},
	"AR": {country: "Argentina", countryCode: "AR", lat: -34.6037, lon: -58.3816},
	"AT": {country: "Austria", countryCode: "AT", lat: 48.2082, lon: 16.3738},
	"AU": {country: "Australia", countryCode: "AU", lat: -33.8688, lon: 151.2093},
	"BE": {country: "Belgium", countryCode: "BE", lat: 50.8503, lon: 4.3517},
	"BG": {country: "Bulgaria", countryCode: "BG", lat: 42.6977, lon: 23.3219},
	"BR": {country: "Brazil", countryCode: "BR", lat: -23.5505, lon: -46.6333},
	"BY": {country: "Belarus", countryCode: "BY", lat: 53.9006, lon: 27.5590},
	"CA": {country: "Canada", countryCode: "CA", lat: 43.6532, lon: -79.3832},
	"CH": {country: "Switzerland", countryCode: "CH", lat: 47.3769, lon: 8.5417},
	"CL": {country: "Chile", countryCode: "CL", lat: -33.4489, lon: -70.6693},
	"CN": {country: "China", countryCode: "CN", lat: 31.2304, lon: 121.4737},
	"CO": {country: "Colombia", countryCode: "CO", lat: 4.7110, lon: -74.0721},
	"CY": {country: "Cyprus", countryCode: "CY", lat: 35.1856, lon: 33.3823},
	"CZ": {country: "Czechia", countryCode: "CZ", lat: 50.0755, lon: 14.4378},
	"DE": {country: "Germany", countryCode: "DE", lat: 50.1109, lon: 8.6821},
	"DK": {country: "Denmark", countryCode: "DK", lat: 55.6761, lon: 12.5683},
	"EE": {country: "Estonia", countryCode: "EE", lat: 59.4370, lon: 24.7536},
	"EG": {country: "Egypt", countryCode: "EG", lat: 30.0444, lon: 31.2357},
	"ES": {country: "Spain", countryCode: "ES", lat: 40.4168, lon: -3.7038},
	"FI": {country: "Finland", countryCode: "FI", lat: 60.1699, lon: 24.9384},
	"FR": {country: "France", countryCode: "FR", lat: 48.8566, lon: 2.3522},
	"GB": {country: "United Kingdom", countryCode: "GB", lat: 51.5074, lon: -0.1278},
	"GE": {country: "Georgia", countryCode: "GE", lat: 41.7151, lon: 44.8271},
	"GR": {country: "Greece", countryCode: "GR", lat: 37.9838, lon: 23.7275},
	"HK": {city: "Hong Kong", country: "Hong Kong", countryCode: "HK", lat: 22.3193, lon: 114.1694},
	"HR": {country: "Croatia", countryCode: "HR", lat: 45.8150, lon: 15.9819},
	"HU": {country: "Hungary", countryCode: "HU", lat: 47.4979, lon: 19.0402},
	"ID": {country: "Indonesia", countryCode: "ID", lat: -6.2088, lon: 106.8456},
	"IE": {country: "Ireland", countryCode: "IE", lat: 53.3498, lon: -6.2603},
	"IL": {country: "Israel", countryCode: "IL", lat: 32.0853, lon: 34.7818},
	"IN": {country: "India", countryCode: "IN", lat: 19.0760, lon: 72.8777},
	"IR": {country: "Iran", countryCode: "IR", lat: 35.6892, lon: 51.3890},
	"IS": {country: "Iceland", countryCode: "IS", lat: 64.1466, lon: -21.9426},
	"IT": {country: "Italy", countryCode: "IT", lat: 45.4642, lon: 9.1900},
	"JP": {country: "Japan", countryCode: "JP", lat: 35.6762, lon: 139.6503},
	"KE": {country: "Kenya", countryCode: "KE", lat: -1.2921, lon: 36.8219},
	"KH": {country: "Cambodia", countryCode: "KH", lat: 11.5564, lon: 104.9282},
	"KM": {country: "Comoros", countryCode: "KM", lat: -11.7172, lon: 43.2473},
	"KR": {country: "South Korea", countryCode: "KR", lat: 37.5665, lon: 126.9780},
	"KZ": {country: "Kazakhstan", countryCode: "KZ", lat: 51.1694, lon: 71.4491},
	"LT": {country: "Lithuania", countryCode: "LT", lat: 54.6872, lon: 25.2797},
	"LU": {city: "Luxembourg", country: "Luxembourg", countryCode: "LU", lat: 49.6116, lon: 6.1319},
	"LV": {country: "Latvia", countryCode: "LV", lat: 56.9496, lon: 24.1052},
	"MA": {country: "Morocco", countryCode: "MA", lat: 33.5731, lon: -7.5898},
	"MD": {country: "Moldova", countryCode: "MD", lat: 47.0105, lon: 28.8638},
	"MO": {city: "Macao", country: "Macao", countryCode: "MO", lat: 22.1987, lon: 113.5439},
	"MX": {country: "Mexico", countryCode: "MX", lat: 19.4326, lon: -99.1332},
	"MY": {country: "Malaysia", countryCode: "MY", lat: 3.1390, lon: 101.6869},
	"NG": {country: "Nigeria", countryCode: "NG", lat: 6.5244, lon: 3.3792},
	"NL": {country: "Netherlands", countryCode: "NL", lat: 52.3676, lon: 4.9041},
	"NO": {country: "Norway", countryCode: "NO", lat: 59.9139, lon: 10.7522},
	"NZ": {country: "New Zealand", countryCode: "NZ", lat: -36.8485, lon: 174.7633},
	"PE": {country: "Peru", countryCode: "PE", lat: -12.0464, lon: -77.0428},
	"PH": {country: "Philippines", countryCode: "PH", lat: 14.5995, lon: 120.9842},
	"PK": {country: "Pakistan", countryCode: "PK", lat: 24.8607, lon: 67.0011},
	"PL": {country: "Poland", countryCode: "PL", lat: 52.2297, lon: 21.0122},
	"PT": {country: "Portugal", countryCode: "PT", lat: 38.7223, lon: -9.1393},
	"RO": {country: "Romania", countryCode: "RO", lat: 44.4268, lon: 26.1025},
	"RS": {country: "Serbia", countryCode: "RS", lat: 44.7866, lon: 20.4489},
	"RU": {country: "Russia", countryCode: "RU", lat: 55.7558, lon: 37.6173},
	"SA": {country: "Saudi Arabia", countryCode: "SA", lat: 24.7136, lon: 46.6753},
	"SE": {country: "Sweden", countryCode: "SE", lat: 59.3293, lon: 18.0686},
	"SG": {city: "Singapore", country: "Singapore", countryCode: "SG", lat: 1.3521, lon: 103.8198},
	"SI": {country: "Slovenia", countryCode: "SI", lat: 46.0569, lon: 14.5058},
	"SK": {country: "Slovakia", countryCode: "SK", lat: 48.1486, lon: 17.1077},
	"TH": {country: "Thailand", countryCode: "TH", lat: 13.7563, lon: 100.5018},
	"TR": {country: "Turkey", countryCode: "TR", lat: 41.0082, lon: 28.9784},
	"TW": {country: "Taiwan", countryCode: "TW", lat: 25.0330, lon: 121.5654},
	"UA": {country: "Ukraine", countryCode: "UA", lat: 50.4501, lon: 30.5234},
	"US": {country: "United States", countryCode: "US", lat: 39.8283, lon: -98.5795},
	"VN": {country: "Vietnam", countryCode: "VN", lat: 21.0278, lon: 105.8342},
	"ZA": {country: "South Africa", countryCode: "ZA", lat: -26.2041, lon: 28.0473},
}

// iataCityCoords maps well-known IATA / network PoP codes frequently used as
// DN42 router hostname labels (e.g. `fra1.burble.dn42`, `us-sjc.xyz1024.dn42`).
var iataCityCoords = map[string]geoRef{
	// North America
	"sjc": {city: "San Jose", country: "United States", countryCode: "US", lat: 37.3382, lon: -121.8863},
	"sfo": {city: "San Francisco", country: "United States", countryCode: "US", lat: 37.7749, lon: -122.4194},
	"fmt": {city: "Fremont", country: "United States", countryCode: "US", lat: 37.5485, lon: -121.9886},
	"lax": {city: "Los Angeles", country: "United States", countryCode: "US", lat: 34.0522, lon: -118.2437},
	"sea": {city: "Seattle", country: "United States", countryCode: "US", lat: 47.6062, lon: -122.3321},
	"las": {city: "Las Vegas", country: "United States", countryCode: "US", lat: 36.1699, lon: -115.1398},
	"phx": {city: "Phoenix", country: "United States", countryCode: "US", lat: 33.4484, lon: -112.0740},
	"slc": {city: "Salt Lake City", country: "United States", countryCode: "US", lat: 40.7608, lon: -111.8910},
	"den": {city: "Denver", country: "United States", countryCode: "US", lat: 39.7392, lon: -104.9903},
	"dfw": {city: "Dallas", country: "United States", countryCode: "US", lat: 32.7767, lon: -96.7970},
	"dal": {city: "Dallas", country: "United States", countryCode: "US", lat: 32.7767, lon: -96.7970},
	"iah": {city: "Houston", country: "United States", countryCode: "US", lat: 29.7604, lon: -95.3698},
	"ord": {city: "Chicago", country: "United States", countryCode: "US", lat: 41.8781, lon: -87.6298},
	"chi": {city: "Chicago", country: "United States", countryCode: "US", lat: 41.8781, lon: -87.6298},
	"kci": {city: "Kansas City", country: "United States", countryCode: "US", lat: 39.0997, lon: -94.5786},
	"atl": {city: "Atlanta", country: "United States", countryCode: "US", lat: 33.7490, lon: -84.3880},
	"mia": {city: "Miami", country: "United States", countryCode: "US", lat: 25.7617, lon: -80.1918},
	"iad": {city: "Ashburn", country: "United States", countryCode: "US", lat: 39.0438, lon: -77.4874},
	"ash": {city: "Ashburn", country: "United States", countryCode: "US", lat: 39.0438, lon: -77.4874},
	"ewr": {city: "Newark", country: "United States", countryCode: "US", lat: 40.7357, lon: -74.1724},
	"nyc": {city: "New York", country: "United States", countryCode: "US", lat: 40.7128, lon: -74.0060},
	"jfk": {city: "New York", country: "United States", countryCode: "US", lat: 40.7128, lon: -74.0060},
	"bos": {city: "Boston", country: "United States", countryCode: "US", lat: 42.3601, lon: -71.0589},
	"yyz": {city: "Toronto", country: "Canada", countryCode: "CA", lat: 43.6532, lon: -79.3832},
	"yul": {city: "Montreal", country: "Canada", countryCode: "CA", lat: 45.5017, lon: -73.5673},
	"yvr": {city: "Vancouver", country: "Canada", countryCode: "CA", lat: 49.2827, lon: -123.1207},

	// Europe
	"fra": {city: "Frankfurt", country: "Germany", countryCode: "DE", lat: 50.1109, lon: 8.6821},
	"nue": {city: "Nuremberg", country: "Germany", countryCode: "DE", lat: 49.4521, lon: 11.0767},
	"nbg": {city: "Nuremberg", country: "Germany", countryCode: "DE", lat: 49.4521, lon: 11.0767},
	"fsn": {city: "Falkenstein", country: "Germany", countryCode: "DE", lat: 50.4779, lon: 12.3713},
	"ber": {city: "Berlin", country: "Germany", countryCode: "DE", lat: 52.5200, lon: 13.4050},
	"muc": {city: "Munich", country: "Germany", countryCode: "DE", lat: 48.1351, lon: 11.5820},
	"dus": {city: "Dusseldorf", country: "Germany", countryCode: "DE", lat: 51.2277, lon: 6.7735},
	"ham": {city: "Hamburg", country: "Germany", countryCode: "DE", lat: 53.5511, lon: 9.9937},
	"ams": {city: "Amsterdam", country: "Netherlands", countryCode: "NL", lat: 52.3676, lon: 4.9041},
	"lon": {city: "London", country: "United Kingdom", countryCode: "GB", lat: 51.5074, lon: -0.1278},
	"lhr": {city: "London", country: "United Kingdom", countryCode: "GB", lat: 51.5074, lon: -0.1278},
	"par": {city: "Paris", country: "France", countryCode: "FR", lat: 48.8566, lon: 2.3522},
	"cdg": {city: "Paris", country: "France", countryCode: "FR", lat: 48.8566, lon: 2.3522},
	"mrs": {city: "Marseille", country: "France", countryCode: "FR", lat: 43.2965, lon: 5.3698},
	"zrh": {city: "Zurich", country: "Switzerland", countryCode: "CH", lat: 47.3769, lon: 8.5417},
	"gva": {city: "Geneva", country: "Switzerland", countryCode: "CH", lat: 46.2044, lon: 6.1432},
	"vie": {city: "Vienna", country: "Austria", countryCode: "AT", lat: 48.2082, lon: 16.3738},
	"lux": {city: "Luxembourg", country: "Luxembourg", countryCode: "LU", lat: 49.6116, lon: 6.1319},
	"bru": {city: "Brussels", country: "Belgium", countryCode: "BE", lat: 50.8503, lon: 4.3517},
	"dub": {city: "Dublin", country: "Ireland", countryCode: "IE", lat: 53.3498, lon: -6.2603},
	"sto": {city: "Stockholm", country: "Sweden", countryCode: "SE", lat: 59.3293, lon: 18.0686},
	"arn": {city: "Stockholm", country: "Sweden", countryCode: "SE", lat: 59.3293, lon: 18.0686},
	"hel": {city: "Helsinki", country: "Finland", countryCode: "FI", lat: 60.1699, lon: 24.9384},
	"osl": {city: "Oslo", country: "Norway", countryCode: "NO", lat: 59.9139, lon: 10.7522},
	"cph": {city: "Copenhagen", country: "Denmark", countryCode: "DK", lat: 55.6761, lon: 12.5683},
	"waw": {city: "Warsaw", country: "Poland", countryCode: "PL", lat: 52.2297, lon: 21.0122},
	"prg": {city: "Prague", country: "Czechia", countryCode: "CZ", lat: 50.0755, lon: 14.4378},
	"mil": {city: "Milan", country: "Italy", countryCode: "IT", lat: 45.4642, lon: 9.1900},
	"mad": {city: "Madrid", country: "Spain", countryCode: "ES", lat: 40.4168, lon: -3.7038},
	"lis": {city: "Lisbon", country: "Portugal", countryCode: "PT", lat: 38.7223, lon: -9.1393},
	"otp": {city: "Bucharest", country: "Romania", countryCode: "RO", lat: 44.4268, lon: 26.1025},
	"sof": {city: "Sofia", country: "Bulgaria", countryCode: "BG", lat: 42.6977, lon: 23.3219},
	"mow": {city: "Moscow", country: "Russia", countryCode: "RU", lat: 55.7558, lon: 37.6173},

	// Asia-Pacific & Others
	"hkg": {city: "Hong Kong", country: "Hong Kong", countryCode: "HK", lat: 22.3193, lon: 114.1694},
	"tyo": {city: "Tokyo", country: "Japan", countryCode: "JP", lat: 35.6762, lon: 139.6503},
	"nrt": {city: "Tokyo", country: "Japan", countryCode: "JP", lat: 35.6762, lon: 139.6503},
	"hnd": {city: "Tokyo", country: "Japan", countryCode: "JP", lat: 35.6762, lon: 139.6503},
	"osa": {city: "Osaka", country: "Japan", countryCode: "JP", lat: 34.6937, lon: 135.5023},
	"kix": {city: "Osaka", country: "Japan", countryCode: "JP", lat: 34.6937, lon: 135.5023},
	"sin": {city: "Singapore", country: "Singapore", countryCode: "SG", lat: 1.3521, lon: 103.8198},
	"sgp": {city: "Singapore", country: "Singapore", countryCode: "SG", lat: 1.3521, lon: 103.8198},
	"tpe": {city: "Taipei", country: "Taiwan", countryCode: "TW", lat: 25.0330, lon: 121.5654},
	"sel": {city: "Seoul", country: "South Korea", countryCode: "KR", lat: 37.5665, lon: 126.9780},
	"icn": {city: "Seoul", country: "South Korea", countryCode: "KR", lat: 37.5665, lon: 126.9780},
	"sha": {city: "Shanghai", country: "China", countryCode: "CN", lat: 31.2304, lon: 121.4737},
	"pvg": {city: "Shanghai", country: "China", countryCode: "CN", lat: 31.2304, lon: 121.4737},
	"pek": {city: "Beijing", country: "China", countryCode: "CN", lat: 39.9042, lon: 116.4074},
	"bjs": {city: "Beijing", country: "China", countryCode: "CN", lat: 39.9042, lon: 116.4074},
	"szx": {city: "Shenzhen", country: "China", countryCode: "CN", lat: 22.5431, lon: 114.0579},
	"hgh": {city: "Hangzhou", country: "China", countryCode: "CN", lat: 30.2741, lon: 120.1551},
	"ctu": {city: "Chengdu", country: "China", countryCode: "CN", lat: 30.5728, lon: 104.0668},
	"wuh": {city: "Wuhan", country: "China", countryCode: "CN", lat: 30.5928, lon: 114.3055},
	"kul": {city: "Kuala Lumpur", country: "Malaysia", countryCode: "MY", lat: 3.1390, lon: 101.6869},
	"bkk": {city: "Bangkok", country: "Thailand", countryCode: "TH", lat: 13.7563, lon: 100.5018},
	"sgn": {city: "Ho Chi Minh City", country: "Vietnam", countryCode: "VN", lat: 10.8231, lon: 106.6297},
	"han": {city: "Hanoi", country: "Vietnam", countryCode: "VN", lat: 21.0278, lon: 105.8342},
	"cgk": {city: "Jakarta", country: "Indonesia", countryCode: "ID", lat: -6.2088, lon: 106.8456},
	"bom": {city: "Mumbai", country: "India", countryCode: "IN", lat: 19.0760, lon: 72.8777},
	"blr": {city: "Bengaluru", country: "India", countryCode: "IN", lat: 12.9716, lon: 77.5946},
	"dxb": {city: "Dubai", country: "United Arab Emirates", countryCode: "AE", lat: 25.2048, lon: 55.2708},
	"syd": {city: "Sydney", country: "Australia", countryCode: "AU", lat: -33.8688, lon: 151.2093},
	"mel": {city: "Melbourne", country: "Australia", countryCode: "AU", lat: -37.8136, lon: 144.9631},
	"akl": {city: "Auckland", country: "New Zealand", countryCode: "NZ", lat: -36.8485, lon: 174.7633},
	"gru": {city: "Sao Paulo", country: "Brazil", countryCode: "BR", lat: -23.5505, lon: -46.6333},
	"jnb": {city: "Johannesburg", country: "South Africa", countryCode: "ZA", lat: -26.2041, lon: 28.0473},
}

func (g geoRef) toGeoPoint(overrideCountry string) *model.GeoPoint {
	country := strings.TrimSpace(overrideCountry)
	if country == "" {
		country = g.country
	}
	return &model.GeoPoint{
		City:        g.city,
		Country:     country,
		CountryCode: g.countryCode,
		Latitude:    g.lat,
		Longitude:   g.lon,
	}
}

// CountryName returns the canonical English country/region name for an ISO-3166 alpha-2 code.
// Unknown non-empty codes fall back to the normalized uppercase code.
func CountryName(isoCode string) string {
	code := strings.ToUpper(strings.TrimSpace(isoCode))
	if code == "" {
		return ""
	}
	if ref, ok := countryCentroids[code]; ok {
		return ref.country
	}
	return code
}

// LookupCountryCentroid maps an ISO-3166 alpha-2 code to a representative GeoPoint.
func LookupCountryCentroid(isoCode, overrideName string) *model.GeoPoint {
	code := strings.ToUpper(strings.TrimSpace(isoCode))
	if code == "" {
		return nil
	}
	ref, ok := countryCentroids[code]
	if !ok {
		return nil
	}
	return ref.toGeoPoint(overrideName)
}

// InferFromHostname extracts a city-level GeoPoint when the leading label of a
// router PTR hostname contains a standard PoP/IATA code (e.g. `fra1.burble.dn42`,
// `us-sjc.xyz1024.dn42`, `edge-hkg01.example.dn42`).
func InferFromHostname(hostname string) *model.GeoPoint {
	host := strings.ToLower(strings.Trim(strings.TrimSpace(hostname), "."))
	if host == "" {
		return nil
	}
	firstLabel, _, _ := strings.Cut(host, ".")
	if firstLabel == "" {
		return nil
	}

	parts := strings.FieldsFunc(firstLabel, func(r rune) bool {
		return r == '-' || r == '_'
	})
	for _, part := range parts {
		code := trimTrailingDigits(part)
		if len(code) != 3 {
			continue
		}
		if ref, ok := iataCityCoords[code]; ok {
			return ref.toGeoPoint("")
		}
	}

	// Handle compact country-only node prefixes like `hk.xyz1024.dn42` or `sg1.example.dn42`
	// for city-states where country and city are unambiguous.
	if len(parts) == 1 {
		code := trimTrailingDigits(parts[0])
		switch code {
		case "hk":
			return iataCityCoords["hkg"].toGeoPoint("")
		case "sg":
			return iataCityCoords["sin"].toGeoPoint("")
		case "jp":
			return iataCityCoords["tyo"].toGeoPoint("")
		case "tw":
			return iataCityCoords["tpe"].toGeoPoint("")
		}
	}

	return nil
}

func trimTrailingDigits(s string) string {
	end := len(s)
	for end > 0 && s[end-1] >= '0' && s[end-1] <= '9' {
		end--
	}
	return s[:end]
}
