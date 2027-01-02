package match

import (
	"regexp"
	"strings"
)

// Never: war and attacks, killing and death, assassination, terror, hostages, sexual content, suicide, slurs.
// The owner's words of 31 December 2026: "I don't want to track offensive or violent things". This check runs
// before every other step and on both venues, so a twin on Kalshi lets nothing in.
//
// It reads titles, questions and tags, not the long description: that text names rules for cases like a
// player's death, and would keep whole sports out. What the words miss is the judge's own check (Verdict.Blocked).
//
// Sports count as sports, combat sports too. So a sports market is free of what stands in sportStems, sportWords
// and sportPhrases (a fight, a shot, a team called Invaders), and of none of the others.

// neverStems block every word that starts with one of them, in sports too.
var neverStems = []string{
	"assassin", "murder", "massacre", "genocid", "hostage", "kidnap", "abduct", "behead", "tortur",
	"suicid", "onlyfans", "airstrike", "missile", "warhead", "invasion",
	"ceasefire", "stabb", "homicid", "manslaughter", "gunshot", "paramilitar",
}

// sportStems block only outside sports. Inside they begin names: Pornpawee, the Terrors, the map Nuke, the Invaders,
// Fatality. The words that are no name stand in neverWords.
var sportStems = []string{"terror", "porn", "nuke", "invad", "fatalit", "detonat", "bombard", "assault"}

// neverWords block the exact word.
var neverWords = map[string]bool{
	"war": true, "wars": true, "warfare": true, "troops": true, "coup": true, "riots": true, "rioting": true, "rioters": true,
	"military": true, "blockade": true, "peace": true, "hamas": true, "hezbollah": true, "houthi": true, "houthis": true,
	// Whole words, not stems: Gunma and Bombay are places.
	"gunman": true, "gunmen": true, "bomb": true, "bombs": true, "bombed": true, "bombing": true, "bombings": true,
	"dead": true, "death": true, "deaths": true, "die": true, "dies": true, "died": true, "dying": true,
	// Whole words, not a stem: an executive and an executor are neither.
	"execute": true, "executes": true, "executing": true, "executed": true, "execution": true, "executions": true,
	"casualty": true, "casualties": true, "slain": true, "corpse": true, "corpses": true,
	"sex": true, "sexual": true, "sexually": true, "sexy": true, "nude": true, "nudes": true, "naked": true,
	"rape": true, "raped": true, "rapist": true, "molest": true, "pedophile": true,
	"capture": true, "captures": true, "captured": true, "annex": true, "annexes": true, "annexed": true,
	"terrorist": true, "terrorists": true, "terrorism": true, "porn": true, "porno": true, "pornography": true, "pornographic": true,
	"invade": true, "invades": true, "invaded": true, "invading": true, "fatalities": true,
	"hanged": true, "hangings": true, "bloodshed": true,
	// Slurs. A short list of the ones that have no other meaning.
	"nigger": true, "niggers": true, "nigga": true, "faggot": true, "faggots": true, "kike": true,
	"retard": true, "retarded": true, "tranny": true, "chink": true, "wetback": true, "spic": true,
}

// sportWords block a market only outside sports: inside they are the game itself, or a name (Riot Games).
var sportWords = map[string]bool{
	"kill": true, "kills": true, "killed": true, "killing": true, "killings": true, "killer": true, "killers": true,
	"attack": true, "attacks": true, "attacked": true, "attacking": true,
	"strike": true, "strikes": true, "struck": true,
	"shoot": true, "shoots": true, "shooting": true, "shootings": true, "shot": true, "shots": true,
	"shooter": true, "shooters": true,
	// A player can be called Slay or Slaughter, and a game Fatal.
	"slay": true, "slays": true, "slaughter": true, "slaughtered": true, "fatal": true, "fatally": true,
	"offensive": true, "fight": true, "fights": true, "fighting": true, "stab": true,
	"bomber": true, "bombers": true, "riot": true,
	"wounded": true, "soldier": true, "soldiers": true, "militant": true, "militants": true, "insurgent": true, "insurgents": true,
	"warplane": true, "warplanes": true, "shelling": true, "shelled": true,
}

// neverPhrases block a text that holds them, written with single spaces and in lower case. The plural with an
// "s" is blocked too. They hold in sports as well: the last lines are violence among people, not the game.
var neverPhrases = []string{
	"air strike", "nuclear weapon", "nuclear test", "nuclear detonation", "military action",
	"military strike", "military operation", "martial law", "cease fire", "mass shooting",
	"pass away", "passes away", "passed away", "passing away",
	"school shooting", "school shooter", "active shooter", "shooting attack", "gun attack", "knife attack",
	"shot dead", "shot and killed", "shot or killed", "killed or shot", "shot to death", "stabbed to death", "beaten to death",
	"terror attack", "terror plot", "terror threat", "terror group", "terror cell", "with assault", "for assault",
	"lethal injection", "electric chair", "ethnic cleansing", "gunned down",
}

// sportPhrases block only outside sports. An army that enters a town is written with the country's name alone.
var sportPhrases = []string{
	"nuclear device", "nuclear war", "launch drone", "launches drone", "launched drone", "drones at", "drones against", "drones into",
	"russia enter", "ukraine enter", "israel enter", "idf enter", "rsf enter", "forces enter", "army enter",
}

// harmless phrases are taken out before the words are looked at.
var harmless = []string{"trade war", "price war", "star wars", "console war", "war of words", "sudden death", "dead heat", "peace prize",
	"military bowl", "soldier field", "enter recession", "enter a recession", "enter eurovision"}

// neverTags are slugs of Polymarket's tags.
var neverTags = map[string]bool{
	"military": true, "military-action": true, "military-strikes": true, "us-military": true, "war": true,
	"wars": true, "ukraine-map": true, "russia-capture": true, "gaza": true, "hamas": true, "hezbollah": true,
	"israel-hamas": true, "diplomacy-ceasefire": true, "ceasefire": true, "drone-strike": true,
	"missile": true, "nuke": true, "nuclear-weapons": true, "mexico-cartel-war": true, "department-of-war": true,
	"terrorism": true, "assassination": true, "death-penalty": true, "crime": true, "shooting": true,
	"mass-shooting": true, "nsfw": true, "adult": true, "onlyfans": true,
}

// sportTags mark a market as sports on Polymarket.
var sportTags = map[string]bool{"sports": true, "esports": true, "combat-sports": true}

// possessive is the "'s" of "Hamas's": `words` drops an apostrophe, which would make the word "hamass".
var possessive = regexp.MustCompile(`['’][sS]\b`)

// Blocked says whether a text names a topic that is never tracked, and the word that says so.
func Blocked(sports bool, texts ...string) (word string, blocked bool) {
	text := " " + strings.Join(words(possessive.ReplaceAllString(strings.Join(texts, " . "), "")), " ") + " "
	for _, phrase := range harmless {
		text = strings.ReplaceAll(text, " "+phrase+" ", " ")
	}
	for _, phrase := range neverPhrases {
		if strings.Contains(text, " "+phrase+" ") || strings.Contains(text, " "+phrase+"s ") {
			return phrase, true
		}
	}
	if !sports {
		for _, phrase := range sportPhrases {
			if strings.Contains(text, " "+phrase+" ") || strings.Contains(text, " "+phrase+"s ") {
				return phrase, true
			}
		}
	}
	for _, w := range strings.Fields(text) {
		if neverWords[w] || (!sports && sportWords[w]) {
			return w, true
		}
		for _, stem := range neverStems {
			if strings.HasPrefix(w, stem) {
				return w, true
			}
		}
		if sports {
			continue
		}
		for _, stem := range sportStems {
			if strings.HasPrefix(w, stem) {
				return w, true
			}
		}
	}
	return "", false
}

// BlockedPoly says whether a Polymarket market is kept out, and why.
func BlockedPoly(p Poly) (why string, blocked bool) {
	sports := false
	for _, tag := range p.Tags {
		if neverTags[tag] {
			return "tag " + tag, true
		}
		sports = sports || sportTags[tag]
	}
	return Blocked(sports, p.EventTitle, p.Question, p.GroupItemTitle)
}

// BlockedKalshi says whether a Kalshi market is kept out, and why.
func BlockedKalshi(k Kalshi) (why string, blocked bool) {
	return Blocked(k.Category == "Sports", k.EventTitle, k.Title, k.YesSubTitle)
}
