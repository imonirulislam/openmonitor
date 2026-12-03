package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestIsBlockedAddr(t *testing.T) {
	blocked := []string{
		"127.0.0.1", "127.255.255.254", "0.0.0.0", "0.1.2.3",
		"10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1",
		"169.254.169.254", "100.64.0.1", "100.127.255.255", "100.100.100.200",
		"192.0.0.1", "198.18.0.1", "198.19.255.255", "224.0.0.1", "240.0.0.1", "255.255.255.255",
		"::", "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254",
		"fe80::1", "fe80::1%eth0", "fc00::1", "fdaa::1", "fd00:ec2::254", "ff02::1",
		"64:ff9b::7f00:1", "64:ff9b:1::1", "2002:7f00:1::1", "2001::1",
	}
	for _, s := range blocked {
		if !isBlockedAddr(netip.MustParseAddr(s)) {
			t.Errorf("%s should be blocked", s)
		}
	}
	allowed := []string{
		"1.1.1.1", "8.8.8.8", "93.184.216.34", "100.63.255.255", "100.128.0.1",
		"172.15.255.255", "172.32.0.1", "198.17.255.255", "198.20.0.1", "223.255.255.255",
		"2606:4700:4700::1111", "2a00:1450:4001::1", "::ffff:8.8.8.8",
	}
	for _, s := range allowed {
		if isBlockedAddr(netip.MustParseAddr(s)) {
			t.Errorf("%s should be allowed", s)
		}
	}
	if !isBlockedAddr(netip.Addr{}) {
		t.Error("the zero Addr should be blocked")
	}
}

func TestAddrAllowedWithPrivateTargets(t *testing.T) {
	for _, s := range []string{"127.0.0.1", "10.0.0.1", "192.168.1.1", "100.64.0.1", "fdaa::1", "::1", "8.8.8.8"} {
		if !addrAllowed(netip.MustParseAddr(s), true) {
			t.Errorf("%s should be allowed with private targets on", s)
		}
	}
	never := []string{
		"169.254.169.254", "169.254.0.1", "::ffff:169.254.169.254", "64:ff9b::a9fe:a9fe",
		"fe80::1", "fe80::1%eth0", "100.100.100.200", "fd00:ec2::254", "fd20:ce::254", "168.63.129.16",
	}
	for _, s := range never {
		if addrAllowed(netip.MustParseAddr(s), true) {
			t.Errorf("%s must stay blocked with private targets on", s)
		}
	}
}

func TestGuardedDialerControl(t *testing.T) {
	control := guardedDialer(time.Second, false).Control
	for _, addr := range []string{"127.0.0.1:80", "[::1]:80", "[::ffff:10.0.0.1]:443", "[fe80::1%lo0]:80", "not-an-address"} {
		if err := control("tcp", addr, nil); !errors.Is(err, errBlockedAddr) {
			t.Errorf("Control(%q) = %v, want errBlockedAddr", addr, err)
		}
	}
	if err := control("tcp4", "93.184.216.34:443", nil); err != nil {
		t.Errorf("public address refused: %v", err)
	}
	if err := guardedDialer(time.Second, true).Control("tcp4", "169.254.169.254:80", nil); !errors.Is(err, errBlockedAddr) {
		t.Errorf("metadata address allowed with private targets on: %v", err)
	}
}

// exemptOnly lets the guard through for one loopback listener and nothing else.
func exemptOnly(t *testing.T, serverURL string) {
	t.Helper()
	exempt := netip.MustParseAddrPort(strings.TrimPrefix(serverURL, "http://"))
	prev := dialAllowed
	dialAllowed = func(ap netip.AddrPort, allowPrivate bool) bool {
		return ap == exempt || prev(ap, allowPrivate)
	}
	t.Cleanup(func() { dialAllowed = prev })
}

func TestProbeRefusesLoopback(t *testing.T) {
	hit := false
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hit = true }))
	defer srv.Close()

	out := probe(context.Background(), Monitor{URL: srv.URL}, 5*time.Second, false)
	if out.Status != "down" || out.Error == nil || *out.Error != errBlockedAddr.Error() {
		t.Fatalf("got status=%s error=%v, want the blocked-address error", out.Status, deref(out.Error))
	}
	if hit {
		t.Fatal("the request reached the loopback server")
	}

	out = probe(context.Background(), Monitor{URL: srv.URL}, 5*time.Second, true)
	if out.Status != "up" {
		t.Fatalf("with private targets on: status=%s error=%v", out.Status, deref(out.Error))
	}
}

func TestProbeRefusesRedirectToLoopback(t *testing.T) {
	hit := false
	internal := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hit = true }))
	defer internal.Close()
	front := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, internal.URL+"/secret", http.StatusFound)
	}))
	defer front.Close()
	exemptOnly(t, front.URL)

	out := probe(context.Background(), Monitor{URL: front.URL, FollowRedirects: true}, 5*time.Second, false)
	if out.Status != "down" || out.Error == nil || *out.Error != errBlockedAddr.Error() {
		t.Fatalf("got status=%s error=%v, want the blocked-address error", out.Status, deref(out.Error))
	}
	if hit {
		t.Fatal("the redirect reached the loopback server")
	}
}

func TestProbeRefusesNameResolvingToLoopback(t *testing.T) {
	hit := false
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hit = true }))
	defer srv.Close()
	_, port, _ := net.SplitHostPort(strings.TrimPrefix(srv.URL, "http://"))

	out := probe(context.Background(), Monitor{URL: "http://localhost:" + port}, 5*time.Second, false)
	if out.Status != "down" || out.Error == nil || *out.Error != errBlockedAddr.Error() {
		t.Fatalf("got status=%s error=%v, want the blocked-address error", out.Status, deref(out.Error))
	}
	if hit {
		t.Fatal("the request reached the loopback server")
	}
}

func TestProbeTCPRefusesLoopback(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	port, _ := strconv.Atoi(strings.TrimPrefix(ln.Addr().String(), "127.0.0.1:"))

	for _, host := range []string{"127.0.0.1", "localhost", "::ffff:127.0.0.1"} {
		out := probeTCP(context.Background(), Monitor{Host: host, Port: port}, 5*time.Second, false)
		if out.Status != "down" || out.Error == nil || *out.Error != errBlockedAddr.Error() {
			t.Errorf("%s: status=%s error=%v, want the blocked-address error", host, out.Status, deref(out.Error))
		}
	}
	out := probeTCP(context.Background(), Monitor{Host: "127.0.0.1", Port: port}, 5*time.Second, true)
	if out.Status != "up" {
		t.Errorf("with private targets on: status=%s error=%v", out.Status, deref(out.Error))
	}
}

func TestCheckDNSName(t *testing.T) {
	for _, h := range []string{
		"", "localhost", "clickhouse", "postgres.", "127.0.0.1", "::1", "[::1]", "10.0.0.1.",
		"api.internal", "printer.local", "foo.localhost", "db.default.svc", "db.default.svc.cluster.local.",
		"router.home.arpa", "API.Internal",
	} {
		if err := checkDNSName(h); !errors.Is(err, errBlockedDNSName) {
			t.Errorf("checkDNSName(%q) = %v, want errBlockedDNSName", h, err)
		}
	}
	for _, h := range []string{"example.com", "example.com.", "a.b.example.co.uk", "localhost.example.com", "_dmarc.example.com"} {
		if err := checkDNSName(h); err != nil {
			t.Errorf("checkDNSName(%q) = %v, want nil", h, err)
		}
	}
}

func TestCheckDNSAnswers(t *testing.T) {
	ips := func(ss ...string) []net.IPAddr {
		var out []net.IPAddr
		for _, s := range ss {
			out = append(out, net.IPAddr{IP: net.ParseIP(s)})
		}
		return out
	}
	if err := checkDNSAnswers(ips("93.184.216.34", "2606:4700:4700::1111")); err != nil {
		t.Errorf("public answers refused: %v", err)
	}
	for _, set := range [][]net.IPAddr{
		ips("127.0.0.1"), ips("93.184.216.34", "10.0.0.5"), ips("172.18.0.3"), ips("fd00::1"), ips("::ffff:192.168.0.1"), ips("168.63.129.16"),
		{{IP: nil}},
	} {
		if err := checkDNSAnswers(set); !errors.Is(err, errNonPublicAnswer) {
			t.Errorf("checkDNSAnswers(%v) = %v, want errNonPublicAnswer", set, err)
		}
	}
}

func TestProbeDNSRefusesInternalTargets(t *testing.T) {
	for _, host := range []string{"localhost", "127.0.0.1", "clickhouse", "api.internal"} {
		out := probeDNS(context.Background(), Monitor{Host: host}, 5*time.Second, false)
		if out.Status != "down" || out.Error == nil || *out.Error != errBlockedDNSName.Error() {
			t.Errorf("%s: status=%s error=%v", host, out.Status, deref(out.Error))
		}
	}
	out := probeDNS(context.Background(), Monitor{Host: "localhost"}, 5*time.Second, true)
	if out.Status != "up" {
		t.Errorf("localhost with private targets on: status=%s error=%v", out.Status, deref(out.Error))
	}
}

func TestDecodeAssertionsCaps(t *testing.T) {
	one := `{"version":"v1","type":"status","compare":"eq","target":200}`
	if _, err := decodeAssertions([]byte("[" + strings.Repeat(one+",", maxAssertions-1) + one + "]")); err != nil {
		t.Errorf("%d assertions refused: %v", maxAssertions, err)
	}
	if got, err := decodeAssertions([]byte("[" + strings.Repeat(one+",", maxAssertions) + one + "]")); err != nil || len(got) != maxAssertions {
		t.Errorf("%d assertions: got %d, err %v; want the first %d", maxAssertions+1, len(got), err, maxAssertions)
	}
	long := func(n int) string { return strings.Repeat("a", n) }
	if _, err := decodeAssertions([]byte(`[{"type":"header","compare":"eq","key":"` + long(128) + `","target":"` + long(1024) + `"}]`)); err != nil {
		t.Errorf("assertion at the caps refused: %v", err)
	}
	for _, raw := range []string{
		`[{"type":"header","compare":"eq","key":"` + long(maxAssertionKeyBytes+1) + `","target":"x"}]`,
		`[{"type":"jsonBody","compare":"eq","path":"` + long(maxAssertionPathBytes+1) + `","target":"x"}]`,
		`[{"type":"textBody","compare":"contains","target":"` + long(maxAssertionTargetBytes) + `"}]`,
	} {
		if _, err := decodeAssertions([]byte(raw)); err == nil {
			t.Errorf("oversized assertion accepted: %.60s", raw)
		}
	}
}

func TestScrubDNSError(t *testing.T) {
	notFound := &net.DNSError{Err: "no such host", Name: "foo.example", Server: "10.96.0.10:53", IsNotFound: true}
	timeout := &net.DNSError{Err: "read udp 10.244.1.5:53124->10.96.0.10:53: i/o timeout", Name: "foo.example", Server: "10.96.0.10:53", IsTimeout: true}
	for _, tc := range []struct {
		err  error
		want string
	}{
		{notFound, "lookup foo.example: no such host"},
		{&net.OpError{Op: "dial", Net: "tcp", Err: notFound}, "dial tcp: lookup foo.example: no such host"},
		{timeout, "lookup foo.example: i/o timeout"},
		{errors.New("connection reset"), "connection reset"},
	} {
		if got := scrubDNSError(tc.err); got != tc.want {
			t.Errorf("scrubDNSError(%v) = %q, want %q", tc.err, got, tc.want)
		}
	}
	if notFound.Server == "" {
		t.Error("the caller's error was mutated")
	}
	if msg := tcpErrorMessage(&net.OpError{Op: "dial", Net: "tcp", Err: notFound}, 5); strings.Contains(msg, "10.96.0.10") {
		t.Errorf("tcp error leaks the resolver: %s", msg)
	}
	if msg := probeErrorMessage(&net.OpError{Op: "dial", Net: "tcp", Err: notFound}); strings.Contains(msg, "10.96.0.10") {
		t.Errorf("http error leaks the resolver: %s", msg)
	}
}

func deref(s *string) string {
	if s == nil {
		return "<nil>"
	}
	return *s
}
