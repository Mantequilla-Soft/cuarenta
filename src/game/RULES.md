# Cuarenta rules implemented (2 players)

Confirmed variant: 2 players, a match is played to 40 over several rounds (the deal alternates; the first dealer is random; the player after the dealer moves first), match + sum + run captures, >20 cards = 6 points.
The details below are the engine's reading of that variant; items marked (assumed) were
not explicitly specified and should be checked.

- Deck: 40 cards (A–7, J, Q, K in 4 suits). Run order: A 2 3 4 5 6 7 J Q K.
- Deal 5 each; table starts empty. When both hands are empty, deal 5 each again
  (4 deals per round). Player 0 moves first by default.
- Each turn: play one card, optionally after claiming a soplo (below). Every capture is
  **optional**, and so is each part of it: you choose exactly which table cards to take, or
  drop the card without taking anything.
  - **Pair**: a card of equal rank can take the table card(s) of that rank.
  - **Sum**: with a numeric card (A=1…7), take 2+ numeric table cards whose values sum to the
    played card. J/Q/K never sum, only pair.
  - **Run (arrastre)**: after a pair or sum, you may also take the table cards of the next
    ascending ranks above the _played_ card, stopping at the first missing rank. You can stop
    the run early (take the first k ranks) but cannot skip a rank, and a run needs its base.
  - Otherwise, or if you choose not to capture, the card is dropped on the table. Table ranks
    are therefore not necessarily unique (an equal card may be left lying next to a dropped one).
- **Soplo**: cards the player could have added to their capture but did not can be claimed by
  the opponent at the start of their turn. They take those cards free, without playing a card,
  and then play as normal; the chance expires as soon as the opponent plays a card.
  - If the player captured, only the rest of the same capture counts: the run they stopped
    short of (and, for a pair, any further equal cards). A different way of capturing is an
    alternative they chose between, not a missed card: with a 7 against 3, 4, 7, J, taking
    3+4+J leaves the 7 alone, and taking 7+J leaves the 3 and 4 alone.
  - If the player just dropped the card, every card it could have captured counts.
  - A soplo scores no points of its own, but if it empties the table it is a **limpia** (+2),
    subject to the 38 rule. Claiming makes you the "last capturer" for leftover cards.
- **Caída** (+2): you pair-capture the card the opponent _just dropped_ (it must be among the
  cards you take). (assumed) Sum captures never score a caída; a caída across a re-deal still
  counts.
- **Limpia** (+2): your capture empties the table. (assumed) It does not score on the final
  play of the round. A capture can score both caída and limpia (+4).
- **Ronda** (+2): a player dealt three or four cards of one rank may announce it, only before
  playing the first card of that deal (a full hand of five), once per deal, and it applies to every
  deal of a round. Announcing is optional: nothing happens if it is not called. It is free (the
  turn continues) and may follow a soplo. The opponent is told a ronda was announced, never its
  rank. (assumed) Four of a kind is worth the same 2 points.
  - **Caída on a ronda**: if the player who announced a ronda drops a card of that rank and the
    opponent takes it by caída (a pair capture of the card just dropped), the opponent **wins the
    game outright**. Automatic, no call needed (assumed). It works even for a player on 38, being
    a caída. It needs the announcement: an unannounced ronda is an ordinary caída (+2).
  - The 38 rule applies: announcing on 38 scores nothing; from 39 the +2 wins the game.
- **Round end**: after the 40th card is played, (assumed) leftover table cards go to the
  last player who captured. A player with more than 20 captured cards scores 6; with exactly
  20 each, no card points.
- **Game**: first to 40 points wins, immediately when reached (including mid-round).
- **38 que no juega**: a player on exactly 38 cannot win with the cards (more than 20), with a
  limpia, or even with a caída that also sweeps the table. Those points are simply not awarded
  (the capture itself still happens, and a "blocked" event is published). Only a plain caída
  (+2) takes them to 40. (assumed) The restriction applies to exactly 38, not to lower scores:
  from 36, a limpia (to 38) or the 6 card points (to 42) still count. The opponent of a player
  on 38 scores normally.
