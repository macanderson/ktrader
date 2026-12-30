package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

func TestAFileLeavesTheDiskOnlyWhenTheBucketHasIt(t *testing.T) {
	var refuse = true
	var keys, bodies []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if refuse {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		keys, bodies = append(keys, r.URL.Path), append(bodies, string(body))
	}))
	defer server.Close()
	dir := t.TempDir()
	path := filepath.Join(dir, "date=x", "file.tsv.zst")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("recorded"), 0o600); err != nil {
		t.Fatal(err)
	}
	client := s3.New(s3.Options{Region: "us-east-2", BaseEndpoint: aws.String(server.URL), UsePathStyle: true,
		Credentials: aws.AnonymousCredentials{}, RetryMaxAttempts: 1})
	bucket := &store{client: client, bucket: "b", prefix: "tape/v1/node=a/", dir: dir, queue: make(chan string, 1)}

	if err := bucket.send(context.Background(), path); err == nil || bucket.took.Load() != 0 {
		t.Fatal("a refusal is no error")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal("removed without the bucket having it")
	}
	refuse = false
	if err := bucket.send(context.Background(), path); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("still on the disk")
	}
	if !slices.Equal(keys, []string{"/b/tape/v1/node=a/date=x/file.tsv.zst"}) || !strings.Contains(bodies[0], "recorded") {
		t.Fatalf("sent %v %q", keys, bodies)
	}
	if bucket.took.Load() == 0 {
		t.Fatal("health does not learn that the bucket took a file")
	}
}
