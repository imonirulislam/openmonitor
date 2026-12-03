package main

import "testing"

func TestAPIURLIsPlaintext(t *testing.T) {
	cases := map[string]bool{
		"http://localhost:5002":                     false,
		"http://127.0.0.1:5002":                     false,
		"http://[::1]:5002":                         false,
		"http://api:5002":                           false,
		"http://api":                                false,
		"https://api.example.com":                   false,
		"http://api.example.com":                    true,
		"http://api.open-monitor.svc.cluster.local": true,
		"http://10.0.0.5:5002":                      true,
		"HTTP://API.EXAMPLE.COM":                    true,
	}
	for raw, want := range cases {
		if got := apiURLIsPlaintext(raw); got != want {
			t.Errorf("apiURLIsPlaintext(%q) = %t, want %t", raw, got, want)
		}
	}
}
