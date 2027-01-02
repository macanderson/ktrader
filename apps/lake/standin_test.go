// Stand-ins for the tests: an S3 that ClickHouse reads and writes, and a ClickHouse server of
// its own for each test. Nothing in here is Kalshi's data.
package main

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// madeUpS3 keeps objects in memory under "<bucket>/<key>". It checks no signature. It knows what
// ClickHouse asks for: put, get (whole or a range), head, delete and a list by prefix.
type madeUpS3 struct {
	mu      sync.Mutex
	objects map[string][]byte
	// Counts requests by kind, so that a test can say what was read.
	asked map[string]int
	// The names of the objects that were read since the test emptied it. A list counts as one, by its bucket and prefix.
	read map[string]bool
	*httptest.Server
}

func newMadeUpS3(t *testing.T) *madeUpS3 {
	t.Helper()
	s := &madeUpS3{objects: map[string][]byte{}, asked: map[string]int{}, read: map[string]bool{}}
	s.Server = httptest.NewServer(http.HandlerFunc(s.serve))
	t.Cleanup(s.Close)
	return s
}

func etagOf(body []byte) string {
	sum := md5.Sum(body)
	return hex.EncodeToString(sum[:])
}

func (s *madeUpS3) put(name string, body []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.objects[name] = append([]byte(nil), body...)
}

func (s *madeUpS3) remove(name string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.objects, name)
}

func (s *madeUpS3) get(name string) ([]byte, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	body, found := s.objects[name]
	return body, found
}

// names gives every object below a prefix, sorted.
func (s *madeUpS3) names(prefix string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var found []string
	for name := range s.objects {
		if strings.HasPrefix(name, prefix) {
			found = append(found, name)
		}
	}
	sort.Strings(found)
	return found
}

// requests says how often the store was asked, all kinds together.
func (s *madeUpS3) requests() (n int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, count := range s.asked {
		n += count
	}
	return n
}

func (s *madeUpS3) serve(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/")
	query := r.URL.Query()
	s.mu.Lock()
	s.asked[r.Method]++
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		if query.Has("list-type") {
			s.read["list "+strings.Trim(name, "/")+"/"+query.Get("prefix")] = true
		} else {
			s.read[name] = true
		}
	}
	s.mu.Unlock()
	switch {
	case r.Method == http.MethodPut:
		body, _ := io.ReadAll(r.Body)
		s.put(name, body)
		w.Header().Set("ETag", `"`+etagOf(body)+`"`)
	case r.Method == http.MethodDelete:
		s.remove(name)
		w.WriteHeader(http.StatusNoContent)
	case r.Method == http.MethodPost && query.Has("delete"):
		// DeleteObjects: ClickHouse sends the keys of one bucket as XML.
		var asked struct {
			Objects []struct {
				Key string `xml:"Key"`
			} `xml:"Object"`
		}
		body, _ := io.ReadAll(r.Body)
		if err := xml.Unmarshal(body, &asked); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		for _, object := range asked.Objects {
			s.remove(strings.TrimSuffix(name, "/") + "/" + object.Key)
		}
		fmt.Fprint(w, `<?xml version="1.0"?><DeleteResult></DeleteResult>`)
	case query.Has("list-type"):
		bucket := strings.Trim(name, "/")
		var out bytes.Buffer
		out.WriteString(`<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>`)
		for _, found := range s.names(bucket + "/" + query.Get("prefix")) {
			body, _ := s.get(found)
			key := strings.TrimPrefix(found, bucket+"/")
			var escaped bytes.Buffer
			_ = xml.EscapeText(&escaped, []byte(key))
			fmt.Fprintf(&out, `<Contents><Key>%s</Key><LastModified>2030-01-01T00:00:00.000Z</LastModified><ETag>"%s"</ETag><Size>%d</Size></Contents>`,
				escaped.String(), etagOf(body), len(body))
		}
		out.WriteString(`</ListBucketResult>`)
		w.Header().Set("Content-Type", "application/xml")
		_, _ = w.Write(out.Bytes())
	case r.Method == http.MethodGet || r.Method == http.MethodHead:
		body, found := s.get(name)
		if !found {
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `<Error><Code>NoSuchKey</Code></Error>`)
			return
		}
		from, to := 0, len(body)-1
		status := http.StatusOK
		if asked := r.Header.Get("Range"); strings.HasPrefix(asked, "bytes=") {
			first, last, _ := strings.Cut(strings.TrimPrefix(asked, "bytes="), "-")
			from, _ = strconv.Atoi(first)
			if last != "" {
				end, _ := strconv.Atoi(last)
				to = min(end, len(body)-1)
			}
			status = http.StatusPartialContent
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", from, to, len(body)))
		}
		w.Header().Set("ETag", `"`+etagOf(body)+`"`)
		w.Header().Set("Last-Modified", "Tue, 01 Jan 2030 00:00:00 GMT")
		w.Header().Set("Accept-Ranges", "bytes")
		w.Header().Set("Content-Length", strconv.Itoa(max(to-from+1, 0)))
		w.WriteHeader(status)
		if r.Method == http.MethodGet && to >= from {
			_, _ = w.Write(body[from : to+1])
		}
	default:
		http.Error(w, "the made-up S3 does not know "+r.Method+" "+r.URL.String(), http.StatusNotImplemented)
	}
}

func clickhouseProgram(t testing.TB) string {
	t.Helper()
	path := os.Getenv("CLICKHOUSE")
	if path == "" {
		path, _ = exec.LookPath("clickhouse")
	}
	if path == "" && os.Getenv("CI") != "" {
		t.Fatal("ClickHouse is missing. Install it and put it in PATH, or name the program in CLICKHOUSE: the loader is only proven by running it")
	}
	if path == "" {
		t.Skip("no clickhouse in PATH and none named in CLICKHOUSE: the loader was not run. CI runs it")
	}
	return path
}

func freePort(t testing.TB) int {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	return listener.Addr().(*net.TCPAddr).Port
}

// serveClickHouse starts the server of the config.xml in folder and returns when it answers at
// address. It runs until the test ends.
func serveClickHouse(t testing.TB, program, folder, address string) error {
	t.Helper()
	server := exec.Command(program, "server", "--config-file="+filepath.Join(folder, "config.xml"))
	server.Dir = folder
	// Nothing of the caller's environment is needed, and it may hold keys.
	server.Env = []string{"HOME=" + folder, "TZ=UTC"}
	var printed strings.Builder
	server.Stderr = &printed
	if err := server.Start(); err != nil {
		return err
	}
	// Closed, not sent to: the loop below and the cleanup both wait for it, and a value that
	// one of them took left the other waiting until the test binary timed out.
	ended := make(chan struct{})
	var exit error
	go func() {
		exit = server.Wait()
		close(ended)
	}()
	t.Cleanup(func() {
		_ = server.Process.Kill()
		<-ended
	})
	deadline := time.Now().Add(60 * time.Second)
	for {
		select {
		case <-ended:
			log, _ := os.ReadFile(filepath.Join(folder, "errors"))
			return fmt.Errorf("no ClickHouse server: it ended with %v\n%s%s", exit, printed.String(), log)
		default:
		}
		if answer, err := http.Get(address + "/ping"); err == nil {
			answer.Body.Close()
			if answer.StatusCode == http.StatusOK {
				return nil
			}
		}
		if time.Now().After(deadline) {
			return errors.New("no ClickHouse server within a minute")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestAServerThatEndsAtItsStartIsAnError(t *testing.T) {
	err := serveClickHouse(t, "false", t.TempDir(), "http://127.0.0.1:1")
	if err == nil || !strings.Contains(err.Error(), "it ended with exit status 1") {
		t.Fatalf("got %v", err)
	}
}

// startClickHouse starts a server with an empty disk and the login `loader`, as the door makes it
// (../door/door.sh): every right on tables, none on logins.
func startClickHouse(t testing.TB, s3 string) (address string) {
	t.Helper()
	program := clickhouseProgram(t)
	// In memory where the machine has such a disk: the tests make and drop tables all the time.
	folder, err := os.MkdirTemp("/dev/shm", "lake-test-")
	if err != nil {
		folder = t.TempDir()
	} else {
		t.Cleanup(func() { os.RemoveAll(folder) })
	}
	// A port is free when it is picked and held by nobody until the server binds it, and the two
	// picks can name the same one. So a server that ends at its start gets new ports, twice.
	for try := 1; ; try++ {
		httpPort, tcpPort := freePort(t), freePort(t)
		config := fmt.Sprintf(`<clickhouse>
  <logger><level>warning</level><log>%[1]s/log</log><errorlog>%[1]s/errors</errorlog></logger>
  <listen_host>127.0.0.1</listen_host><http_port>%[2]d</http_port><tcp_port>%[3]d</tcp_port>
  <path>%[1]s/data/</path><tmp_path>%[1]s/tmp/</tmp_path><user_files_path>%[1]s/files/</user_files_path>
  <user_directories><users_xml><path>%[1]s/users.xml</path></users_xml><local_directory><path>%[1]s/access/</path></local_directory></user_directories>
  <mark_cache_size>268435456</mark_cache_size>
  <query_log remove="1"/><trace_log remove="1"/><metric_log remove="1"/><text_log remove="1"/><part_log remove="1"/>
  <asynchronous_metric_log remove="1"/><processors_profile_log remove="1"/><query_metric_log remove="1"/><error_log remove="1"/>
  <latency_log remove="1"/><background_schedule_pool_log remove="1"/>
  <s3><all><endpoint>%[4]s/</endpoint><access_key_id>made</access_key_id><secret_access_key>up</secret_access_key></all></s3>
</clickhouse>`, folder, httpPort, tcpPort, s3)
		users := `<clickhouse><profiles><default/></profiles><quotas><default/></quotas><users>
  <boss><password>boss</password><networks><ip>127.0.0.1</ip></networks><profile>default</profile><quota>default</quota><access_management>1</access_management></boss>
</users></clickhouse>`
		for name, text := range map[string]string{"config.xml": config, "users.xml": users} {
			if err := os.WriteFile(filepath.Join(folder, name), []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		address = fmt.Sprintf("http://127.0.0.1:%d", httpPort)
		err := serveClickHouse(t, program, folder, address)
		if err == nil {
			break
		}
		if try == 3 {
			t.Fatal(err)
		}
		t.Log(err)
	}
	boss := &clickhouse{address: address, user: "boss", password: "boss"}
	// The rights of ../door/door.sh, word for word.
	for _, statement := range []string{
		"CREATE USER loader IDENTIFIED WITH sha256_password BY 'made-up' HOST LOCAL",
		"GRANT SELECT, INSERT, ALTER, CREATE, DROP, TRUNCATE, OPTIMIZE, SHOW, SYSTEM, KILL QUERY, dictGet ON *.* TO loader",
		"GRANT READ, WRITE ON S3 TO loader",
	} {
		if err := boss.run(context.Background(), statement); err != nil {
			t.Fatal(err)
		}
	}
	return address
}
