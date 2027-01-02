// Finished segments go to the bucket. A file leaves the disk only after S3 has confirmed
// its SHA-256. As `apps/tape/store.go`.
package main

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

// Raw lines of Kalshi's REST API lie below this key (`notes/platform/all-data/SPEC.md` in
// macanderson/ktrader-data, package S5).
const bucketPrefix = "rest/v1/"

type putter interface {
	PutObject(context.Context, *s3.PutObjectInput, ...func(*s3.Options)) (*s3.PutObjectOutput, error)
}

type store struct {
	client         putter
	bucket, prefix string
	dir            string
	queue          chan string
	waiting        atomic.Int64
	sent, bytes    atomic.Int64
	// When the bucket last took a file, and since when a file has waited, in ns since 1970.
	// 0: none.
	took, waitingSince atomic.Int64
}

func (s *store) add(path string) {
	if s.waiting.Add(1) == 1 {
		s.waitingSince.Store(time.Now().UnixNano())
	}
	s.queue <- path
}

// run ends when the queue is closed and empty. Start several.
func (s *store) run(ctx context.Context) {
	for path := range s.queue {
		for pause := time.Second; ; pause = min(2*pause, time.Minute) {
			err := s.send(ctx, path)
			if err == nil {
				break
			}
			log.Printf("the bucket did not take %s: %v", filepath.Base(path), err)
			if !sleep(ctx, pause) {
				// The next start finds the file.
				break
			}
		}
		if s.waiting.Add(-1) == 0 {
			s.waitingSince.Store(0)
		}
	}
}

func (s *store) send(ctx context.Context, path string) error {
	name, err := filepath.Rel(s.dir, path)
	if err != nil {
		return err
	}
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	// The SDK sends the checksum along, and S3 refuses a body that does not match it.
	if _, err := s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket: &s.bucket, Key: aws.String(s.prefix + filepath.ToSlash(name)), Body: file,
		ContentLength: aws.Int64(info.Size()), ChecksumAlgorithm: types.ChecksumAlgorithmSha256,
	}); err != nil {
		return err
	}
	s.sent.Add(1)
	s.bytes.Add(info.Size())
	s.took.Store(time.Now().UnixNano())
	return os.Remove(path)
}
