// Kalshi over REST and the headers for its socket. Reads only: nothing here can
// place an order.
package main

import (
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	restURL    = "https://external-api-read.kalshi.com/trade-api/v2"
	socketURL  = "wss://external-api-ws.kalshi.com/trade-api/ws/v2"
	socketPath = "/trade-api/ws/v2"
	// The perpetual futures are an exchange of their own. Kalshi calls it "margin".
	perpsURL  = "wss://external-api-margin-ws.kalshi.com/trade-api/ws/v2/margin"
	perpsPath = "/trade-api/ws/v2/margin"
)

type credentials struct {
	id  string
	key crypto.Signer
}

// parseKey takes a PEM file, or the base64 of a whole PEM file.
func parseKey(text string) (crypto.Signer, error) {
	text = strings.TrimSpace(text)
	if !strings.Contains(text, "-----BEGIN") {
		if whole, err := base64.StdEncoding.DecodeString(text); err == nil {
			text = string(whole)
		}
	}
	block, _ := pem.Decode([]byte(text))
	if block == nil {
		return nil, errors.New("KALSHI_PRIVATE_KEY is not a PEM file")
	}
	if key, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		return key, nil
	}
	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		// The error of x509 could quote the input, so it is not passed on.
		return nil, errors.New("KALSHI_PRIVATE_KEY cannot be read")
	}
	switch key := key.(type) {
	case *rsa.PrivateKey:
		return key, nil
	case ed25519.PrivateKey:
		return key, nil
	}
	return nil, errors.New("KALSHI_PRIVATE_KEY is neither RSA nor Ed25519")
}

// headers signs `timestamp + GET + path`. Kalshi refuses a timestamp that is 30 seconds off.
func (c credentials) headers(path string, now time.Time) (http.Header, error) {
	ts := strconv.FormatInt(now.UnixMilli(), 10)
	message := []byte(ts + "GET" + path)
	var signature []byte
	var err error
	if _, isRSA := c.key.(*rsa.PrivateKey); isRSA {
		sum := sha256.Sum256(message)
		signature, err = c.key.Sign(rand.Reader, sum[:], &rsa.PSSOptions{SaltLength: rsa.PSSSaltLengthEqualsHash, Hash: crypto.SHA256})
	} else {
		signature, err = c.key.Sign(rand.Reader, message, crypto.Hash(0))
	}
	if err != nil {
		return nil, err
	}
	h := http.Header{}
	h.Set("KALSHI-ACCESS-KEY", c.id)
	h.Set("KALSHI-ACCESS-TIMESTAMP", ts)
	h.Set("KALSHI-ACCESS-SIGNATURE", base64.StdEncoding.EncodeToString(signature))
	return h, nil
}

type market struct {
	Ticker string `json:"ticker"`
}

// The wait between two requests of this process, whatever list they are for. A page costs
// 10 of Kalshi's 200 tokens a second, which the bot needs too: at this pace two recorders
// take under 30.
const listSpacing = 700 * time.Millisecond

// pacer gives out turns, `every` apart.
type pacer struct {
	every time.Duration

	mu   sync.Mutex
	next time.Time
}

// wait is false when ctx ended first.
func (p *pacer) wait(ctx context.Context) bool {
	p.mu.Lock()
	turn := time.Now()
	if p.next.After(turn) {
		turn = p.next
	}
	p.next = turn.Add(p.every)
	p.mu.Unlock()
	return sleep(ctx, time.Until(turn))
}

type rest struct {
	client *http.Client
	url    string
	pace   *pacer
}

// listMarkets hands every market to `each`, a page at a time. `status` is "open", or
// "unopened" for those that were made and do not trade yet: the news names a market only when
// it is made. `mve` is Kalshi's `mve_filter`: "exclude" for regular markets, "only" for combos.
func (r rest) listMarkets(ctx context.Context, status, mve string, each func([]market)) error {
	cursor := ""
	for {
		q := url.Values{"status": {status}, "limit": {"1000"}, "mve_filter": {mve}}
		if cursor != "" {
			q.Set("cursor", cursor)
		}
		var page struct {
			Markets []market `json:"markets"`
			Cursor  string   `json:"cursor"`
		}
		if err := r.getJSON(ctx, r.url+"/markets?"+q.Encode(), &page); err != nil {
			return err
		}
		each(page.Markets)
		if page.Cursor == "" {
			return nil
		}
		cursor = page.Cursor
	}
}

// listPerps gives every perpetual future. Kalshi answers with all of them at once.
func (r rest) listPerps(ctx context.Context) ([]market, error) {
	var page struct {
		Markets []market `json:"markets"`
	}
	err := r.getJSON(ctx, r.url+"/margin/markets", &page)
	return page.Markets, err
}

func (r rest) getJSON(ctx context.Context, address string, into any) error {
	var last error
	for try := range 8 {
		if try > 0 && !sleep(ctx, time.Duration(1<<min(try, 5))*time.Second) {
			return ctx.Err()
		}
		if !r.pace.wait(ctx) {
			return ctx.Err()
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
		if err != nil {
			return err
		}
		res, err := r.client.Do(req)
		if err != nil {
			last = err
			continue
		}
		body, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err == nil && res.StatusCode == http.StatusOK {
			if err = json.Unmarshal(body, into); err == nil {
				return nil
			}
		}
		last = fmt.Errorf("kalshi answered %d: %v", res.StatusCode, err)
	}
	return last
}

// sleep is false when ctx ended first.
func sleep(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
