// The one way to ClickHouse: its HTTP port on this machine, one statement a request.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
)

type clickhouse struct {
	address, user, password string
	// The first part of every statement's query id. A loader that starts ends the statements that
	// an earlier one left running by this name (`writes` in load.go).
	name  string
	count atomic.Int64
	// Called before every statement. The tests end the loader here, between any two steps.
	before func(statement string) error
	// Settings that go with every statement.
	settings map[string]string
	client   *http.Client
}

// An answer of ClickHouse that is no success. `text` is all of it, for the program to look at.
// What is printed is only the error's number and name and the statement's id: ClickHouse's
// text can hold a value of the row it stopped at, and the loader reads rows that are kept shut.
// The whole text is in ClickHouse's own log on the server, under the id.
type refused struct {
	status int
	text   string
	id     string
}

var refusalName = regexp.MustCompile(`\(([A-Z][A-Z0-9_]+)\)`)

func (r *refused) Error() string {
	code, _, _ := strings.Cut(strings.TrimPrefix(strings.TrimSpace(r.text), "Code: "), ".")
	if _, err := strconv.Atoi(code); err != nil {
		code = "?"
	}
	named := "?"
	if all := refusalName.FindAllStringSubmatch(r.text, -1); len(all) > 0 {
		named = all[len(all)-1][1]
	}
	return fmt.Sprintf("ClickHouse refused with HTTP %d, code %s %s (query id %s)", r.status, code, named, r.id)
}

// ask sends one statement and gives the body of the answer. `database` is where names without a
// database are looked up. `data` is what an INSERT without SELECT inserts.
func (c *clickhouse) ask(ctx context.Context, database, statement string, data io.Reader) ([]byte, error) {
	if c.before != nil {
		if err := c.before(statement); err != nil {
			return nil, err
		}
	}
	values := url.Values{}
	if database != "" {
		values.Set("database", database)
	}
	id := fmt.Sprintf("%s-%d", c.name, c.count.Add(1))
	values.Set("query_id", id)
	for setting, value := range c.settings {
		values.Set(setting, value)
	}
	// Whole numbers as numbers, also above 2^53: the decoder reads them into integers.
	values.Set("output_format_json_quote_64bit_integers", "0")
	// An answer that fails half way says so in its status and not in the middle of its body.
	values.Set("wait_end_of_query", "1")
	var body io.Reader = strings.NewReader(statement)
	if data != nil {
		values.Set("query", statement)
		body = data
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.address+"/?"+values.Encode(), body)
	if err != nil {
		return nil, err
	}
	request.Header.Set("X-ClickHouse-User", c.user)
	request.Header.Set("X-ClickHouse-Key", c.password)
	client := c.client
	if client == nil {
		client = http.DefaultClient
	}
	answer, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	defer answer.Body.Close()
	said, err := io.ReadAll(answer.Body)
	if err != nil {
		return nil, err
	}
	if answer.StatusCode != http.StatusOK {
		return nil, &refused{answer.StatusCode, string(said), id}
	}
	return said, nil
}

func (c *clickhouse) run(ctx context.Context, statement string) error {
	_, err := c.ask(ctx, "", statement, nil)
	return err
}

func (c *clickhouse) runIn(ctx context.Context, database, statement string) error {
	_, err := c.ask(ctx, database, statement, nil)
	return err
}

// rows runs a SELECT and decodes its rows into `into`, a pointer to a slice of structs whose
// fields carry the columns' names as `json` tags.
func (c *clickhouse) rows(ctx context.Context, database, statement string, into any) error {
	said, err := c.ask(ctx, database, statement+"\nFORMAT JSON", nil)
	if err != nil {
		return err
	}
	var answer struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(said, &answer); err != nil {
		return fmt.Errorf("ClickHouse answered no JSON: %w", err)
	}
	decoder := json.NewDecoder(bytes.NewReader(answer.Data))
	decoder.UseNumber()
	return decoder.Decode(into)
}

// text quotes a value as a String of ClickHouse's SQL.
func text(value string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(value) + "'"
}

// name quotes the name of a database, table or column.
func name(value string) string {
	return "`" + strings.NewReplacer(`\`, `\\`, "`", "\\`").Replace(value) + "`"
}

// unknownTable says whether ClickHouse refused because a table or database is not there.
func unknownTable(err error) bool {
	var no *refused
	return errors.As(err, &no) && (strings.Contains(no.text, "UNKNOWN_TABLE") || strings.Contains(no.text, "UNKNOWN_DATABASE"))
}

// statements splits the text of a `.sql` file at every `;` that ends a statement. It knows
// `--` comments and texts in single quotes, which is all that ../sql uses.
func statements(file string) []string {
	var found []string
	var one strings.Builder
	flush := func() {
		if strings.TrimSpace(one.String()) != "" {
			found = append(found, strings.TrimSpace(one.String()))
		}
		one.Reset()
	}
	for i := 0; i < len(file); i++ {
		switch {
		case strings.HasPrefix(file[i:], "--"):
			end := strings.IndexByte(file[i:], '\n')
			if end < 0 {
				end = len(file) - i
			}
			i += end - 1
		case file[i] == '\'':
			end := i + 1
			for end < len(file) && file[end] != '\'' {
				if file[end] == '\\' {
					end++
				}
				end++
			}
			one.WriteString(file[i:min(end+1, len(file))])
			i = end
		case file[i] == ';':
			flush()
		default:
			one.WriteByte(file[i])
		}
	}
	flush()
	return found
}
