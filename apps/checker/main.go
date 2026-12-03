// OpenMonitor status checker.
//
// Polls the API for the list of enabled monitors, runs HTTP probes on a per-monitor
// schedule, and posts results back to the API. Stateless — safe to run multiple replicas;
// the API handles state and event emission.
package main

import (
	"context"
	"flag"
	"log"
	"net"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func main() {
	flag.Parse()

	cfg := Config{
		APIBaseURL:     envOr("API_URL", "http://localhost:5002"),
		APIToken:       os.Getenv("PROBE_TOKEN"),
		RefreshEvery:   parseDurationEnv("CHECKER_REFRESH_INTERVAL", 30*time.Second),
		DefaultTimeout: parseDurationEnv("CHECKER_DEFAULT_TIMEOUT_MS", 10*time.Second),
		DatabaseURL:    os.Getenv("DATABASE_URL"),

		AllowPrivateTargets: parseBoolEnv("CHECKER_ALLOW_PRIVATE_TARGETS", false),
	}
	if cfg.APIToken == "" {
		log.Fatal("PROBE_TOKEN must be set")
	}

	// The region is a property of the token, resolved server-side, so the
	// checker no longer knows or asserts where it is running.
	log.Printf("checker starting api=%s", cfg.APIBaseURL)
	if apiURLIsPlaintext(cfg.APIBaseURL) {
		if parseBoolEnv("CHECKER_REQUIRE_HTTPS", false) {
			log.Fatalf("API_URL %s is plaintext http to a remote host and CHECKER_REQUIRE_HTTPS is set", cfg.APIBaseURL)
		}
		log.Printf("WARNING: API_URL %s is plaintext http to a remote host: PROBE_TOKEN and every probe result cross the network unencrypted. Use https://, or set CHECKER_REQUIRE_HTTPS=1 to refuse to start", cfg.APIBaseURL)
	}
	if cfg.AllowPrivateTargets {
		log.Printf("private targets ALLOWED (CHECKER_ALLOW_PRIVATE_TARGETS=true): probes may reach loopback and private addresses; link-local and metadata stay blocked")
	} else {
		log.Printf("private targets blocked: probes to loopback, private and link-local addresses are refused")
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		s := <-sig
		log.Printf("%s received, shutting down", s)
		cancel()
	}()

	r := NewRunner(cfg)
	r.Run(ctx)
}

// Loopback and single-label hosts (compose or same-namespace service names)
// stay on the host or its private network, so http there is not flagged.
func apiURLIsPlaintext(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || !strings.EqualFold(u.Scheme, "http") {
		return false
	}
	host := strings.TrimSuffix(u.Hostname(), ".")
	if ip := net.ParseIP(host); ip != nil {
		return !ip.IsLoopback()
	}
	if strings.EqualFold(host, "localhost") {
		return false
	}
	return strings.Contains(host, ".")
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func parseBoolEnv(key string, def bool) bool {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		log.Printf("invalid %s=%q, using default %t", key, v, def)
		return def
	}
	return b
}

func parseDurationEnv(key string, def time.Duration) time.Duration {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	// Accept either a duration string ("30s") or a millisecond integer.
	if d, err := time.ParseDuration(v); err == nil {
		return d
	}
	if ms, err := strconv.Atoi(v); err == nil {
		return time.Duration(ms) * time.Millisecond
	}
	log.Printf("invalid %s=%q, using default %s", key, v, def)
	return def
}
