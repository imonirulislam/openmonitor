package main

import (
	"errors"
	"net"
	"net/netip"
	"strings"
	"syscall"
	"time"
)

var (
	errBlockedAddr     = errors.New("target address is not allowed (private or link-local)")
	errBlockedDNSName  = errors.New("target name is not allowed (internal name or IP literal)")
	errNonPublicAnswer = errors.New("resolves to a non-public address")
)

var nat64Prefix = netip.MustParsePrefix("64:ff9b::/96")

// Ranges the netip predicates in isBlockedAddr don't already cover.
var blockedPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("240.0.0.0/4"),
	nat64Prefix,
	netip.MustParsePrefix("64:ff9b:1::/48"),
	netip.MustParsePrefix("2001::/32"),
	netip.MustParsePrefix("2002::/16"),
}

// Cloud metadata endpoints the link-local rule misses: inside ranges the flag opens up, or public (Azure WireServer).
var metadataPrefixes = []netip.Prefix{
	netip.MustParsePrefix("100.100.100.200/32"),
	netip.MustParsePrefix("168.63.129.16/32"),
	netip.MustParsePrefix("fd00:ec2::/32"),
	netip.MustParsePrefix("fd20:ce::254/128"),
}

// Prefix.Contains never matches a zoned or IPv4-mapped address, so both are stripped first.
func normalizeAddr(a netip.Addr) netip.Addr {
	return a.WithZone("").Unmap()
}

func inPrefixes(a netip.Addr, prefixes []netip.Prefix) bool {
	for _, p := range prefixes {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

func isBlockedAddr(a netip.Addr) bool {
	if !a.IsValid() {
		return true
	}
	a = normalizeAddr(a)
	return a.IsLoopback() ||
		a.IsPrivate() ||
		a.IsLinkLocalUnicast() ||
		a.IsLinkLocalMulticast() ||
		a.IsMulticast() ||
		a.IsUnspecified() ||
		inPrefixes(a, blockedPrefixes)
}

// isAlwaysBlockedAddr is the part of the guard CHECKER_ALLOW_PRIVATE_TARGETS cannot switch off.
func isAlwaysBlockedAddr(a netip.Addr) bool {
	if !a.IsValid() {
		return true
	}
	a = normalizeAddr(a)
	if nat64Prefix.Contains(a) {
		b := a.As16()
		a = netip.AddrFrom4([4]byte{b[12], b[13], b[14], b[15]})
	}
	return a.IsLinkLocalUnicast() || inPrefixes(a, metadataPrefixes)
}

func addrAllowed(a netip.Addr, allowPrivate bool) bool {
	if isAlwaysBlockedAddr(a) {
		return false
	}
	return allowPrivate || !isBlockedAddr(a)
}

// A variable so tests can exempt the loopback httptest server they have to reach.
var dialAllowed = func(ap netip.AddrPort, allowPrivate bool) bool {
	return addrAllowed(ap.Addr(), allowPrivate)
}

// guardedDialer checks the address actually being connected to, after DNS, so
// redirect hops and rebinding answers are covered as well as the first dial.
func guardedDialer(timeout time.Duration, allowPrivate bool) *net.Dialer {
	return &net.Dialer{
		Timeout:   timeout,
		KeepAlive: 30 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			ap, err := netip.ParseAddrPort(address)
			if err != nil || !dialAllowed(ap, allowPrivate) {
				return errBlockedAddr
			}
			return nil
		},
	}
}

// scrubDNSError renders err without the checker's own resolver address, which
// Go puts in every lookup failure ("lookup x on 10.96.0.10:53: ...").
func scrubDNSError(err error) string {
	msg := err.Error()
	var d *net.DNSError
	if !errors.As(err, &d) {
		return msg
	}
	// A copy: concurrent lookups of one name can share the same *DNSError.
	c := *d
	c.Server = ""
	c.UnwrapErr = nil
	if strings.Contains(c.Err, "->") || (d.Server != "" && strings.Contains(c.Err, d.Server)) {
		c.Err = "resolver unreachable"
		if d.IsTimeout {
			c.Err = "i/o timeout"
		}
	}
	return strings.Replace(msg, d.Error(), c.Error(), 1)
}

var internalNameSuffixes = []string{
	".internal",
	".local",
	".localhost",
	".svc",
	".cluster.local",
	".home.arpa",
}

// checkDNSName is a cheap pre-filter only; checkDNSAnswers is the control.
func checkDNSName(host string) error {
	name := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
	if name == "" || !strings.Contains(name, ".") {
		return errBlockedDNSName
	}
	if _, err := netip.ParseAddr(strings.Trim(name, "[]")); err == nil {
		return errBlockedDNSName
	}
	for _, suffix := range internalNameSuffixes {
		if strings.HasSuffix(name, suffix) {
			return errBlockedDNSName
		}
	}
	return nil
}

func checkDNSAnswers(ips []net.IPAddr) error {
	for _, ip := range ips {
		a, ok := netip.AddrFromSlice(ip.IP)
		if !ok || isBlockedAddr(a) || isAlwaysBlockedAddr(a) {
			return errNonPublicAnswer
		}
	}
	return nil
}
