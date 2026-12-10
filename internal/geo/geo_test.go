package geo

import "testing"

func TestCountryName(t *testing.T) {
	cases := []struct {
		code string
		want string
	}{
		{"US", "United States"},
		{"hk", "Hong Kong"},
		{" ch ", "Switzerland"},
		{"FR", "France"},
		{"TW", "Taiwan"},
		{"AU", "Australia"},
		{"ZZ", "ZZ"},
		{"", ""},
	}
	for _, tc := range cases {
		if got := CountryName(tc.code); got != tc.want {
			t.Errorf("CountryName(%q) = %q, want %q", tc.code, got, tc.want)
		}
	}
}

func TestLookupCountryCentroid(t *testing.T) {
	if len(countryCentroids) < 70 {
		t.Fatalf("expected 70+ countries in shared table, got %d", len(countryCentroids))
	}

	for code, ref := range countryCentroids {
		pt := LookupCountryCentroid(code, "")
		if pt == nil {
			t.Fatalf("LookupCountryCentroid(%q) returned nil", code)
		}
		if pt.CountryCode != code || pt.Country != ref.country {
			t.Errorf("LookupCountryCentroid(%q) = %+v", code, pt)
		}
		if pt.Latitude < -90 || pt.Latitude > 90 || pt.Longitude < -180 || pt.Longitude > 180 {
			t.Errorf("invalid coordinates for %s: (%f, %f)", code, pt.Latitude, pt.Longitude)
		}
	}

	overridden := LookupCountryCentroid("de", "Deutschland")
	if overridden == nil || overridden.Country != "Deutschland" || overridden.CountryCode != "DE" {
		t.Fatalf("override country failed: %+v", overridden)
	}

	if LookupCountryCentroid("", "") != nil || LookupCountryCentroid("XX", "") != nil {
		t.Errorf("expected nil for empty or unknown country code")
	}
}

func TestInferFromHostname(t *testing.T) {
	cases := []struct {
		host     string
		wantCity string
		wantCC   string
	}{
		{"fra1.burble.dn42", "Frankfurt", "DE"},
		{"us-sjc.xyz1024.dn42", "San Jose", "US"},
		{"edge_hkg02.example.dn42.", "Hong Kong", "HK"},
		{"TYO.example.dn42", "Tokyo", "JP"},
		{"hk.xyz1024.dn42", "Hong Kong", "HK"},
		{"sg1.example.dn42", "Singapore", "SG"},
		{"jp2.example.dn42", "Tokyo", "JP"},
		{"tw.example.dn42", "Taiwan", "TW"},
	}
	// Note: tw maps to Taipei city in TW.
	cases[len(cases)-1].wantCity = "Taipei"

	for _, tc := range cases {
		got := InferFromHostname(tc.host)
		if got == nil {
			t.Errorf("InferFromHostname(%q) = nil, want %s/%s", tc.host, tc.wantCity, tc.wantCC)
			continue
		}
		if got.City != tc.wantCity || got.CountryCode != tc.wantCC {
			t.Errorf("InferFromHostname(%q) = (%s, %s), want (%s, %s)", tc.host, got.City, got.CountryCode, tc.wantCity, tc.wantCC)
		}
	}

	for _, nonPop := range []string{"", ".", "anycast.dn42", "dns1.example.dn42", "core-transit.dn42", "router.dn42"} {
		if got := InferFromHostname(nonPop); got != nil {
			t.Errorf("InferFromHostname(%q) = %+v, want nil", nonPop, got)
		}
	}
}
