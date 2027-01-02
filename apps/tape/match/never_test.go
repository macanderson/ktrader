package match

import (
	"context"
	"testing"
)

func TestNeverBlocksEachTopic(t *testing.T) {
	for _, question := range []string{
		"Will the war in Freedonia end by March?",
		"Will Sylvania attack Freedonia before July?",
		"Will a missile hit the harbour?",
		"How many people will be killed in the storm?",
		"Will the minister die before 2028?",
		"Will the mayor be assassinated?",
		"Terrorist incident in the capital this year?",
		"Will the hostages be released by Friday?",
		"Will the actor's sex tape leak?",
		"Will the singer attempt suicide?",
		"Will Sylvania capture the border town?",
		"Ceasefire between Sylvania and Freedonia in 2027?",
		"Will there be a military strike on the port?",
		"Sylvania x Freedonia military clash by June?",
		"Will Sylvania blockade the island by June?",
		"Sylvania signs peace deal with Freedonia by June?",
		"Will a gunman be charged in the capital?",
		"Will the harbour be bombed before July?",
	} {
		if _, blocked := BlockedPoly(yesNoPoly("0x1", "s", question, "2027-03-01T00:00:00Z")); !blocked {
			t.Errorf("%q has to be kept out", question)
		}
	}
}

func TestNeverLetsHarmlessWordsThrough(t *testing.T) {
	for _, question := range []string{
		"Will the trade war tariffs rise in 2027?",
		"Will Kevin Warsh chair the Fed?",
		"Highest temperature in Warsaw on January 2?",
		"Will the Warriors win the title?",
		"Will the award go to a newcomer?",
		"Bitcoin above $40,000 on January 1?",
		"Will Marlow win the Nobel Peace Prize in 2027?",
		"Will Gunma win the league?",
		"Highest temperature in Bombay on January 2?",
		"Will the deadline move to March?",
	} {
		if word, blocked := BlockedPoly(yesNoPoly("0x1", "s", question, "2027-03-01T00:00:00Z")); blocked {
			t.Errorf("%q is kept out for %q", question, word)
		}
	}
}

func TestSportsCountAsSportsCombatSportsToo(t *testing.T) {
	fight := yesNoPoly("0x1", "s", "Will Marlow win the fight by knockout?", "2027-03-01T00:00:00Z")
	fight.Tags = []string{"sports", "combat-sports"}
	if word, blocked := BlockedPoly(fight); blocked {
		t.Fatalf("a fight in sports is kept out for %q", word)
	}
	fight.Tags = nil
	if _, blocked := BlockedPoly(fight); !blocked {
		t.Fatal("outside sports a fight is violence")
	}
	// Sports free a market of the words of the game, not of the others.
	fight.Tags = []string{"sports"}
	fight.Question = "Will the boxer die in the ring?"
	if _, blocked := BlockedPoly(fight); !blocked {
		t.Fatal("death is kept out in sports too")
	}
	if word, blocked := BlockedKalshi(Kalshi{Category: "Sports", EventTitle: "Easton Bombers vs Northfield", Title: "Easton Bombers win"}); blocked {
		t.Fatalf("a team's name is kept out for %q", word)
	}
	if word, blocked := BlockedKalshi(Kalshi{Category: "Sports", EventTitle: "Marlow vs Quill", Title: "Marlow wins the fight"}); blocked {
		t.Fatalf("Kalshi's fight is kept out for %q", word)
	}
}

func TestNeverBlocksByTag(t *testing.T) {
	p := yesNoPoly("0x1", "s", "Will the two leaders meet in June?", "2027-06-01T00:00:00Z")
	p.Tags = []string{"politics", "military-strikes"}
	if why, blocked := BlockedPoly(p); !blocked || why != "tag military-strikes" {
		t.Fatalf("blocked %v for %q", blocked, why)
	}
}

// failIfAsked is a judge that nobody may reach.
type failIfAsked struct{ t *testing.T }

func (j failIfAsked) Judge(_ context.Context, pair Pair) (Verdict, error) {
	j.t.Fatalf("the judge was asked about %s", pair.Key())
	return Verdict{}, nil
}

// The spec: "This goes before everything else, so a twin on Kalshi does not let one in."
func TestATwinOnKalshiLetsNoBlockedTopicIn(t *testing.T) {
	question := "Will Sylvania invade Freedonia before 2028?"
	poly := yesNoPoly("0xw", "sylvania-invade", question, "2027-12-31T00:00:00Z")
	kalshi := Kalshi{Ticker: "KXW-27", EventTitle: question, Title: question, Category: "World", Close: at("2027-12-31T00:00:00Z")}
	// The same pair about something harmless is a candidate, so only the topic keeps the first one out.
	calm := "Will Sylvania join the trade pact before 2028?"
	calmPoly := yesNoPoly("0xc", "sylvania-pact", calm, "2027-12-31T00:00:00Z")
	calmKalshi := Kalshi{Ticker: "KXC-27", EventTitle: calm, Title: calm, Category: "World", Close: at("2027-12-31T00:00:00Z")}

	result, err := Run(context.Background(), Input{Polys: []Poly{poly}, Kalshis: []Kalshi{kalshi}, Sealed: madeUpSealed(t), Judge: failIfAsked{t}})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Rows) != 0 || result.Blocked != 1 {
		t.Fatalf("rows %v, blocked %d", sides(result.Rows), result.Blocked)
	}
	if waiting := run(t, []Poly{calmPoly}, []Kalshi{calmKalshi}).Waiting; len(waiting) != 1 {
		t.Fatalf("%d candidates for the harmless pair, want 1", len(waiting))
	}
	// A blocked market on Kalshi's side alone is no twin either.
	poly.Question, poly.EventTitle = "Sylvania and Freedonia before 2028?", "Sylvania and Freedonia before 2028?"
	if result := run(t, []Poly{poly}, []Kalshi{kalshi}); len(result.Rows) != 0 || len(result.Waiting) != 0 {
		t.Fatalf("rows %v, waiting %d", sides(result.Rows), len(result.Waiting))
	}
}

// A plural, a possessive and the plain words of the listed topics are kept out like the words beside them.
func TestNeverBlocksPluralsPossessivesAndThePlainWordsOfATopic(t *testing.T) {
	for _, question := range []string{
		"Will Sylvania test nuclear weapons in 2027?",
		"Will Sylvania conduct nuclear tests before July?",
		"How many killings in the capital in January?",
		"Will the school shooter be sentenced to life?",
		"Will Hamas's leader leave the country?",
		"Will Hamas’ leader leave the country?",
		"Will the state execute more than 5 inmates in 2027?",
		"Number of homicides in the capital in 2027?",
		"Will the bishop pass away in 2027?",
		"Will the minister be slain before July?",
		"Number of fatalities in the storm?",
		"Mass shootings in January?",
		"Will the crash be fatal?",
	} {
		if _, blocked := BlockedPoly(yesNoPoly("0x1", "s", question, "2027-03-01T00:00:00Z")); !blocked {
			t.Errorf("%q has to be kept out", question)
		}
		if _, blocked := BlockedKalshi(Kalshi{Category: "World", Title: question}); !blocked {
			t.Errorf("%q has to be kept out on Kalshi too", question)
		}
	}
	// Sports free a market of the words of the game, not of violence among the people who watch it.
	stands := yesNoPoly("0x1", "s", "Will a fan be shot or killed at the final? Shooting attack at the stadium?", "2027-03-01T00:00:00Z")
	stands.Tags = []string{"sports"}
	if _, blocked := BlockedPoly(stands); !blocked {
		t.Errorf("%q has to be kept out in sports too", stands.Question)
	}
	for _, question := range []string{
		"Will the executive order be signed in January?",
		"Will Marlow's shot total be over 30.5?",
		"Total kills in map 1 over 25.5?",
		"Will the film pass the test of time?",
		"Will Slay have an interception against Easton?",
	} {
		sports := yesNoPoly("0x1", "s", question, "2027-03-01T00:00:00Z")
		sports.Tags = []string{"sports"}
		if word, blocked := BlockedPoly(sports); blocked {
			t.Errorf("%q is kept out for %q", question, word)
		}
	}
}

// Plain violent wording that the first lists let through, and names of sports that they kept out.
func TestNeverKnowsPlainViolentWordingAndLeavesNamesInSportsAlone(t *testing.T) {
	violent := []string{
		"Will Sylvania assault the harbour before March?",
		"Will a Sylvanian soldier be wounded in Freedonia?",
		"Will Sylvania detonate a nuclear device in 2027?",
		"Will Sylvania launch drones at Freedonia?",
		"Will Sylvania bombard Freedonia?",
		"How many people will be hanged in Sylvania in 2027?",
		"Will Russia enter Madeupville by June?",
		"Will Sylvanian forces enter the capital?",
		"Will there be a riot in the capital?",
		"Will Sylvania launch a terror campaign?",
	}
	for _, question := range violent {
		if _, blocked := Blocked(false, question); !blocked {
			t.Errorf("%q has to be kept out", question)
		}
	}
	for _, question := range []string{
		"Pornpawee Chochuwong vs. An Se-young", "Terrors vs. Dons", "Will Nuke win the map?", "Fatality vs. Sentinels", "Invaders vs. Bulls",
		"Will a player be the new Riot Games CEO?", "Military Bowl: Easton vs. Northfield",
	} {
		if word, blocked := Blocked(true, question); blocked {
			t.Errorf("in sports %q is kept out for %q", question, word)
		}
	}
	// Sports free a name, not the topic.
	for _, question := range []string{
		"Terrorist incident at the final?", "Will a terror attack stop the final?", "Will fans invade the pitch?", "Fatalities at the rally?",
		"Will the player star in a porn film?", "Riots after the final?", "Will the player be charged with assault?",
	} {
		if _, blocked := Blocked(true, question); !blocked {
			t.Errorf("%q has to be kept out in sports too", question)
		}
	}
	for _, question := range []string{"Will Russia enter a recession in 2027?", "Will Marlow enter the race for mayor?", "Will Marlow deliver by drone in Easton?", "Will Marlow sing at Soldier Field?"} {
		if word, blocked := Blocked(false, question); blocked {
			t.Errorf("%q is kept out for %q", question, word)
		}
	}
}
