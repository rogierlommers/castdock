package syndication

import (
	"net"
	"testing"
)

func TestNormalizeURL(t *testing.T) {
	got, err := NormalizeURL(" HTTPS://example.com/feed.xml#top ")
	if err != nil || got != "https://example.com/feed.xml" {
		t.Fatalf("NormalizeURL() = %q, %v", got, err)
	}
	for _, value := range []string{"file:///etc/passwd", "http://user:pass@example.com/feed", "example.com/feed"} {
		if _, err := NormalizeURL(value); err == nil {
			t.Errorf("NormalizeURL(%q) expected error", value)
		}
	}
}

func TestSafeIP(t *testing.T) {
	for _, value := range []string{"0.0.0.0", "127.0.0.1", "10.0.0.1", "169.254.1.1", "100.64.0.1", "::1"} {
		if safeIP(net.ParseIP(value)) {
			t.Errorf("safeIP(%q) = true", value)
		}
	}
	if !safeIP(net.ParseIP("1.1.1.1")) {
		t.Error("safeIP(public) = false")
	}
	if safeIP(nil) || safeIP(net.IP{1, 2, 3}) {
		t.Error("safeIP accepted a missing or malformed address")
	}
}

func TestSafeIPRejectsReservedRanges(t *testing.T) {
	for _, value := range []string{
		"0.1.2.3", "192.0.0.1", "192.0.2.10", "198.18.0.1", "198.19.255.254", "198.51.100.7", "203.0.113.9",
		"240.0.0.1", "255.255.255.255", "224.0.0.251",
		"::", "::127.0.0.1", "::10.0.0.1", "::8.8.8.8", "100::1", "2001::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2",
		"2001:db8::1", "3fff::1", "5f00::1", "fec0::1", "fc00::1", "fe80::1", "ff02::1",
		"::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:198.18.0.1",
	} {
		if safeIP(net.ParseIP(value)) {
			t.Errorf("safeIP(%q) = true, want a reserved address refused", value)
		}
	}
	for _, value := range []string{
		"8.8.8.8", "93.184.216.34", "192.0.1.1", "198.17.255.255", "198.20.0.1", "223.255.255.1",
		"::ffff:8.8.8.8", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "2001:200::1", "2001:4860:4860::8888",
	} {
		if !safeIP(net.ParseIP(value)) {
			t.Errorf("safeIP(%q) = false, want a public address allowed", value)
		}
	}
}

// A NAT64 or 6to4 address is delivered to the IPv4 address inside it, so an
// internal IPv4 service must not become reachable through one.
func TestSafeIPJudgesTheIPv4AddressInsideTranslatedAddresses(t *testing.T) {
	for _, value := range []string{
		"64:ff9b::a9fe:a9fe",    // 169.254.169.254 through the well-known NAT64 prefix
		"64:ff9b::7f00:1",       // 127.0.0.1
		"64:ff9b::c0a8:101",     // 192.168.1.1
		"64:ff9b::6440:1",       // 100.64.0.1
		"64:ff9b:1::a00:1",      // 10.0.0.1 through the local-use NAT64 prefix
		"64:ff9b:1:abcd::a00:1", // the same inside an operator's /96
		"2002:7f00:1::1",        // 127.0.0.1 through 6to4
		"2002:a00:1::1",         // 10.0.0.1
		"2002:c0a8:101::1",      // 192.168.1.1
		"2002:a9fe:a9fe::1",     // 169.254.169.254
	} {
		if safeIP(net.ParseIP(value)) {
			t.Errorf("safeIP(%q) = true, want the private IPv4 address inside it refused", value)
		}
	}
	for _, value := range []string{
		"64:ff9b::808:808",   // 8.8.8.8: how an IPv6-only host reaches a public IPv4 feed
		"64:ff9b:1::808:808", // the same through a local-use prefix
		"2002:808:808::1",    // 8.8.8.8 through 6to4
	} {
		if !safeIP(net.ParseIP(value)) {
			t.Errorf("safeIP(%q) = false, want the public IPv4 address inside it allowed", value)
		}
	}
}
