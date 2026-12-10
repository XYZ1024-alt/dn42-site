package agent

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	ipdb "github.com/bird-chinese-community/DN42-IPDB-SDK/go"

	"github.com/XYZ1024-alt/dn42-site/internal/geo"
	"github.com/XYZ1024-alt/dn42-site/internal/model"
)

// MTREnricher enriches MTR hops with offline DN42-IPDB geographic and ASN metadata.
type MTREnricher interface {
	EnrichMTR(mtr *model.LGStreamMTR)
	Close() error
}

// HostEnrichment holds geographic and ASN organization fields extracted from a DN42-IPDB lookup.
type HostEnrichment struct {
	ASN        *uint32
	ASNOrg     string
	Geo        *model.GeoPoint
	CountryGeo *model.GeoPoint
	RegGeo     *model.GeoPoint
	Anycast    bool
}

// IPDBEnricher reads the local DN42-IPDB bundle shared with xmtr without performing network I/O.
// It caches the opened database in memory and automatically reloads when current.json changes.
type IPDBEnricher struct {
	dn42DB   string
	cacheDir string
	logger   *slog.Logger

	mu            sync.RWMutex
	db            *ipdb.Database
	pointerPath   string
	pointerMtime  time.Time
	warnedMissing bool
}

// NewIPDBEnricher creates an offline DN42-IPDB enricher configured from XmtrConfig.
func NewIPDBEnricher(cfg XmtrConfig, logger *slog.Logger) *IPDBEnricher {
	if logger == nil {
		logger = slog.Default()
	}
	return &IPDBEnricher{
		dn42DB:   strings.TrimSpace(cfg.DN42DB),
		cacheDir: strings.TrimSpace(cfg.CacheDir),
		logger:   logger,
	}
}

// EnrichMTR populates ASNOrg, missing ASN, and valid Geo coordinates on each hop host.
// Failures degrade gracefully without failing the MTR trace.
func (e *IPDBEnricher) EnrichMTR(mtr *model.LGStreamMTR) {
	if e == nil || mtr == nil || len(mtr.Hops) == 0 {
		return
	}

	e.ensureFresh()

	e.mu.RLock()
	defer e.mu.RUnlock()

	cache := make(map[string]HostEnrichment)
	for i := range mtr.Hops {
		for j := range mtr.Hops[i].Hosts {
			host := &mtr.Hops[i].Hosts[j]
			ip := strings.TrimSpace(host.IP)
			if ip == "" {
				continue
			}

			var enriched HostEnrichment
			if e.db != nil {
				var seen bool
				enriched, seen = cache[ip]
				if !seen {
					if res, err := e.db.Lookup(ip); err == nil {
						enriched = ExtractHostEnrichment(res)
					}
					cache[ip] = enriched
				}

				if host.ASN == nil && enriched.ASN != nil {
					asnVal := *enriched.ASN
					host.ASN = &asnVal
				}
				if enriched.ASNOrg != "" {
					host.ASNOrg = enriched.ASNOrg
				} else if host.ASN != nil {
					if info, ok := e.db.LookupASN(*host.ASN); ok && info.AsName != nil {
						if name := strings.TrimSpace(*info.AsName); name != "" {
							host.ASNOrg = name
						}
					}
				}
			}

			resolvedGeo := resolveBestHostGeo(host, enriched, e.db)
			if resolvedGeo != nil {
				geoCopy := *resolvedGeo
				host.Geo = &geoCopy
			}
		}
	}
}

// resolveBestHostGeo selects the most specific valid geographic point for a hop:
// 1. Exact city-level coordinates from DN42-IPDB (`location.latitude/longitude`).
// 2. Standard PoP/IATA city code in the hop's PTR hostname (e.g. `fra1.burble.dn42`).
// 3. Deployed prefix country from DN42-IPDB (`country.iso_code`).
// 4. Non-anycast registered country from DN42-IPDB (`registered_country` or single-country ASN).
func resolveBestHostGeo(host *model.LGStreamMTRHost, enriched HostEnrichment, db *ipdb.Database) *model.GeoPoint {
	if enriched.Geo != nil {
		return enriched.Geo
	}
	if host.Hostname != nil {
		if popGeo := geo.InferFromHostname(*host.Hostname); popGeo != nil {
			return popGeo
		}
	}
	if enriched.CountryGeo != nil {
		return enriched.CountryGeo
	}
	if enriched.Anycast {
		return nil
	}
	if enriched.RegGeo != nil {
		return enriched.RegGeo
	}
	if db != nil && host.ASN != nil {
		if info, ok := db.LookupASN(*host.ASN); ok && len(info.RegisteredCountries) == 1 {
			rc := info.RegisteredCountries[0]
			if pt := geo.LookupCountryCentroid(rc.ISOCode, rc.Names["en"]); pt != nil {
				return pt
			}
		}
	}
	return nil
}

// Close releases any opened DN42-IPDB database readers.
func (e *IPDBEnricher) Close() error {
	if e == nil {
		return nil
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.db == nil {
		return nil
	}
	err := e.db.Close()
	e.db = nil
	e.pointerPath = ""
	e.pointerMtime = time.Time{}
	return err
}

func (e *IPDBEnricher) ensureFresh() {
	watchPath, mtime, exists := e.statActivePointer()

	// Fast path: check under read lock if already loaded and unchanged.
	e.mu.RLock()
	if e.db != nil && exists && watchPath == e.pointerPath && mtime.Equal(e.pointerMtime) {
		e.mu.RUnlock()
		return
	}
	e.mu.RUnlock()

	e.mu.Lock()
	defer e.mu.Unlock()

	// Re-check after acquiring write lock.
	watchPath, mtime, exists = e.statActivePointer()
	if e.db != nil && exists && watchPath == e.pointerPath && mtime.Equal(e.pointerMtime) {
		return
	}

	db, loadedPath, loadedMtime, err := e.openDatabase()
	if err != nil {
		if !e.warnedMissing {
			e.warnedMissing = true
			e.logger.Warn("DN42-IPDB offline cache unavailable; skipping geo enrichment", "error", err)
		}
		return
	}

	if e.db != nil {
		_ = e.db.Close()
	}
	e.db = db
	e.pointerPath = loadedPath
	e.pointerMtime = loadedMtime
	e.warnedMissing = false
}

func (e *IPDBEnricher) statActivePointer() (path string, mtime time.Time, ok bool) {
	if e.dn42DB != "" {
		metaPath := filepath.Join(e.dn42DB, "metadata.json")
		if info, err := os.Stat(metaPath); err == nil {
			return metaPath, info.ModTime(), true
		}
		return "", time.Time{}, false
	}
	if e.cacheDir == "" {
		return "", time.Time{}, false
	}

	rustPtr := filepath.Join(e.cacheDir, "xmtr", "dn42-ipdb", "rust", "v2", "current.json")
	if info, err := os.Stat(rustPtr); err == nil {
		return rustPtr, info.ModTime(), true
	}

	goPtr := filepath.Join(e.cacheDir, "xmtr", "dn42-ipdb", "go", "v2", "current.json")
	if info, err := os.Stat(goPtr); err == nil {
		return goPtr, info.ModTime(), true
	}

	return "", time.Time{}, false
}

func (e *IPDBEnricher) openDatabase() (*ipdb.Database, string, time.Time, error) {
	// (a) Explicit dn42_db bundle directory.
	if e.dn42DB != "" {
		metaPath := filepath.Join(e.dn42DB, "metadata.json")
		info, err := os.Stat(metaPath)
		if err != nil {
			return nil, "", time.Time{}, fmt.Errorf("stat dn42_db %q: %w", e.dn42DB, err)
		}
		db, err := ipdb.Open(e.dn42DB)
		if err != nil {
			return nil, "", time.Time{}, fmt.Errorf("open dn42_db %q: %w", e.dn42DB, err)
		}
		return db, metaPath, info.ModTime(), nil
	}

	if e.cacheDir == "" {
		return nil, "", time.Time{}, fmt.Errorf("no dn42_db or cache_dir configured")
	}

	cacheRoot := filepath.Join(e.cacheDir, "xmtr", "dn42-ipdb")

	// (b) Shared xmtr Rust SDK v2 cache pointer.
	rustPtr := filepath.Join(cacheRoot, "rust", "v2", "current.json")
	if info, err := os.Stat(rustPtr); err == nil {
		bundleDir, err := resolveVersionPointer(rustPtr)
		if err != nil {
			return nil, "", time.Time{}, fmt.Errorf("resolve rust current.json %q: %w", rustPtr, err)
		}
		db, err := ipdb.Open(bundleDir)
		if err != nil {
			return nil, "", time.Time{}, fmt.Errorf("open rust cached bundle %q: %w", bundleDir, err)
		}
		return db, rustPtr, info.ModTime(), nil
	}

	// (c) Fallback to Go SDK v2 cache layout if present.
	goPtr := filepath.Join(cacheRoot, "go", "v2", "current.json")
	if info, err := os.Stat(goPtr); err == nil {
		db, err := ipdb.OpenCached(cacheRoot)
		if err != nil {
			return nil, "", time.Time{}, fmt.Errorf("open go cached bundle %q: %w", cacheRoot, err)
		}
		return db, goPtr, info.ModTime(), nil
	}

	return nil, "", time.Time{}, fmt.Errorf("cached DN42-IPDB bundle not found under %q", cacheRoot)
}

type cacheVersionPointer struct {
	Version string `json:"version"`
}

func resolveVersionPointer(pointerPath string) (string, error) {
	data, err := os.ReadFile(pointerPath)
	if err != nil {
		return "", fmt.Errorf("read %q: %w", pointerPath, err)
	}
	if len(data) > ipdb.MaxManifestBytes {
		return "", fmt.Errorf("pointer %q exceeds max manifest size", pointerPath)
	}
	var ptr cacheVersionPointer
	if err := json.Unmarshal(data, &ptr); err != nil {
		return "", fmt.Errorf("decode %q: %w", pointerPath, err)
	}
	if !isValidHexVersion(ptr.Version) {
		return "", fmt.Errorf("invalid cache version %q in %q", ptr.Version, pointerPath)
	}
	return filepath.Join(filepath.Dir(pointerPath), ptr.Version), nil
}

func isValidHexVersion(v string) bool {
	if len(v) != 64 {
		return false
	}
	for i := 0; i < len(v); i++ {
		c := v[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// ExtractHostEnrichment parses ASN, ASNOrg, and GeoPoint tiers from a DN42-IPDB lookup result.
// Exact city Geo is only returned when real valid non-(0,0) coordinates exist; country-level
// fallback coordinates are populated separately in CountryGeo and RegGeo.
func ExtractHostEnrichment(res ipdb.Result) HostEnrichment {
	var out HostEnrichment

	if asnMatch, ok := res.Records["asn"]; ok {
		if asnNum, ok := asUint32(asnMatch.Data["autonomous_system_number"]); ok && asnNum > 0 {
			out.ASN = &asnNum
		}
		if org, ok := asString(asnMatch.Data["autonomous_system_organization"]); ok {
			out.ASNOrg = strings.TrimSpace(org)
		}
		if isAnycastRecord(asnMatch.Data) {
			out.Anycast = true
		}
	}

	if cityMatch, ok := res.Records["city"]; ok {
		out.Geo = extractGeoPoint(cityMatch.Data)
		if out.CountryGeo == nil {
			out.CountryGeo = extractCountryGeo(cityMatch.Data, "country")
		}
		if out.RegGeo == nil {
			out.RegGeo = extractCountryGeo(cityMatch.Data, "registered_country")
		}
		if isAnycastRecord(cityMatch.Data) {
			out.Anycast = true
		}
	}

	if countryMatch, ok := res.Records["country"]; ok {
		if out.CountryGeo == nil {
			out.CountryGeo = extractCountryGeo(countryMatch.Data, "country")
		}
		if out.RegGeo == nil {
			out.RegGeo = extractCountryGeo(countryMatch.Data, "registered_country")
		}
		if isAnycastRecord(countryMatch.Data) {
			out.Anycast = true
		}
	}

	return out
}

func isAnycastRecord(data ipdb.Record) bool {
	dn42Map, ok := asMap(data["dn42"])
	if !ok {
		return false
	}
	if anycast, ok := asString(dn42Map["anycast"]); ok {
		val := strings.ToLower(strings.TrimSpace(anycast))
		if val == "published" || val == "observed" || val == "true" {
			return true
		}
	}
	if types, ok := dn42Map["network_types"].([]any); ok {
		for _, item := range types {
			if s, ok := asString(item); ok && strings.EqualFold(strings.TrimSpace(s), "anycast") {
				return true
			}
		}
	}
	return false
}

func extractCountryGeo(data ipdb.Record, field string) *model.GeoPoint {
	countryMap, ok := asMap(data[field])
	if !ok {
		return nil
	}
	iso, ok := asString(countryMap["iso_code"])
	if !ok || strings.TrimSpace(iso) == "" {
		return nil
	}
	var enName string
	if names, ok := asMap(countryMap["names"]); ok {
		if en, ok := asString(names["en"]); ok {
			enName = strings.TrimSpace(en)
		}
	}
	return geo.LookupCountryCentroid(iso, enName)
}

func extractGeoPoint(data ipdb.Record) *model.GeoPoint {
	loc, ok := asMap(data["location"])
	if !ok {
		return nil
	}
	lat, hasLat := asFloat64(loc["latitude"])
	lon, hasLon := asFloat64(loc["longitude"])
	if !hasLat || !hasLon {
		return nil
	}
	if math.IsNaN(lat) || math.IsInf(lat, 0) || math.IsNaN(lon) || math.IsInf(lon, 0) {
		return nil
	}
	if lat < -90 || lat > 90 || lon < -180 || lon > 180 {
		return nil
	}
	if lat == 0 && lon == 0 {
		return nil
	}

	point := &model.GeoPoint{
		Latitude:  lat,
		Longitude: lon,
	}

	if cityMap, ok := asMap(data["city"]); ok {
		if names, ok := asMap(cityMap["names"]); ok {
			if en, ok := asString(names["en"]); ok {
				point.City = strings.TrimSpace(en)
			}
		}
	}

	if countryMap, ok := asMap(data["country"]); ok {
		if iso, ok := asString(countryMap["iso_code"]); ok {
			point.CountryCode = strings.ToUpper(strings.TrimSpace(iso))
		}
		if names, ok := asMap(countryMap["names"]); ok {
			if en, ok := asString(names["en"]); ok {
				point.Country = strings.TrimSpace(en)
			}
		}
	}

	return point
}

func asMap(v any) (map[string]any, bool) {
	switch m := v.(type) {
	case map[string]any:
		return m, true
	case ipdb.Record:
		return map[string]any(m), true
	default:
		return nil, false
	}
}

func asString(v any) (string, bool) {
	s, ok := v.(string)
	return s, ok
}

func asFloat64(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case uint64:
		return float64(n), true
	case uint32:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	default:
		return 0, false
	}
}

func asUint32(v any) (uint32, bool) {
	switch n := v.(type) {
	case uint32:
		return n, true
	case uint64:
		if n <= math.MaxUint32 {
			return uint32(n), true
		}
		return 0, false
	case int:
		if n >= 0 && uint64(n) <= math.MaxUint32 {
			return uint32(n), true
		}
		return 0, false
	case int64:
		if n >= 0 && uint64(n) <= math.MaxUint32 {
			return uint32(n), true
		}
		return 0, false
	case float64:
		if n >= 0 && n <= math.MaxUint32 && math.Trunc(n) == n {
			return uint32(n), true
		}
		return 0, false
	case json.Number:
		u, err := n.Int64()
		if err == nil && u >= 0 && uint64(u) <= math.MaxUint32 {
			return uint32(u), true
		}
		return 0, false
	default:
		return 0, false
	}
}
