package syndication

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strings"
)

var ErrUnsafeURL = errors.New("feed URL is not allowed")

func NormalizeURL(raw string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", fmt.Errorf("%w: invalid URL", ErrUnsafeURL)
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", fmt.Errorf("%w: scheme must be http or https", ErrUnsafeURL)
	}
	if parsed.Hostname() == "" || parsed.User != nil {
		return "", fmt.Errorf("%w: URL must have a host and no credentials", ErrUnsafeURL)
	}
	parsed.Fragment = ""
	return parsed.String(), nil
}

// withoutRequestURL drops the URL that net/http attaches to a failed request.
// Feed, chapter and enclosure URLs can carry private subscription tokens, and
// these errors are logged and stored as a feed's last error. The cause is
// kept, so callers can still test for cancellation, timeouts or ErrUnsafeURL.
func withoutRequestURL(err error) error {
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return urlErr.Err
	}
	return err
}

// safeIP reports whether a resolved address may be dialed for a feed, chapter
// or enclosure request: a public unicast address, and for an IPv6 address
// that carries an IPv4 one, a public IPv4 address inside it.
func safeIP(ip net.IP) bool {
	address, ok := netip.AddrFromSlice(ip)
	return ok && safeAddress(address.Unmap())
}

func safeAddress(address netip.Addr) bool {
	if !address.IsGlobalUnicast() || address.IsPrivate() || address.IsLoopback() ||
		address.IsUnspecified() || address.IsLinkLocalUnicast() {
		return false
	}
	for _, reserved := range reservedPrefixes {
		if reserved.Contains(address) {
			return false
		}
	}
	// A translator or tunnel delivers these to the IPv4 address inside them,
	// so that address decides. On an IPv6-only host with NAT64 every public
	// IPv4-only feed arrives this way and must keep working.
	if embedded, ok := embeddedIPv4(address); ok {
		return safeAddress(embedded)
	}
	return true
}

// reservedPrefixes are special-purpose ranges that are not public hosts and
// that the netip predicates above do not cover.
var reservedPrefixes = parsePrefixes(
	"0.0.0.0/8",       // "this network"
	"100.64.0.0/10",   // carrier-grade NAT
	"192.0.0.0/24",    // IETF protocol assignments
	"192.0.2.0/24",    // documentation
	"198.18.0.0/15",   // benchmarking
	"198.51.100.0/24", // documentation
	"203.0.113.0/24",  // documentation
	"240.0.0.0/4",     // reserved, and limited broadcast
	"::/96",           // IPv4-compatible IPv6, deprecated
	"100::/64",        // discard-only
	"2001::/23",       // IETF protocol assignments, including Teredo
	"2001:db8::/32",   // documentation
	"3fff::/20",       // documentation
	"5f00::/16",       // segment routing identifiers
	"fec0::/10",       // site-local, deprecated
)

var (
	nat64WellKnown = netip.MustParsePrefix("64:ff9b::/96")
	// nat64LocalUse leaves the layout to the operator; the usual /96 layout,
	// with the IPv4 address in the last four bytes, is assumed.
	nat64LocalUse = netip.MustParsePrefix("64:ff9b:1::/48")
	sixToFour     = netip.MustParsePrefix("2002::/16")
)

// embeddedIPv4 returns the IPv4 address a NAT64 or 6to4 address stands for.
func embeddedIPv4(address netip.Addr) (netip.Addr, bool) {
	bytes := address.As16()
	switch {
	case !address.Is6():
		return netip.Addr{}, false
	case nat64WellKnown.Contains(address), nat64LocalUse.Contains(address):
		return netip.AddrFrom4([4]byte(bytes[12:16])), true
	case sixToFour.Contains(address):
		return netip.AddrFrom4([4]byte(bytes[2:6])), true
	}
	return netip.Addr{}, false
}

func parsePrefixes(values ...string) []netip.Prefix {
	prefixes := make([]netip.Prefix, 0, len(values))
	for _, value := range values {
		prefixes = append(prefixes, netip.MustParsePrefix(value))
	}
	return prefixes
}
