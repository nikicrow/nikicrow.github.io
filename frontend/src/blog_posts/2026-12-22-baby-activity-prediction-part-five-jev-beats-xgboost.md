---
title: "Part 5: Jev finally beats XGBoost — predicting what my baby will do next (and when)"
slug: "baby-activity-prediction-jev-beats-xgboost"
date: 2026-12-22
category: AI
excerpt: "I changed the baby data problem from binary sleep prediction to multiclass activity + timing, ran a 10-iteration hill climb of Jev vs XGBoost, and Jev won 22 out of 22 metrics on the blind test set."
published: true
tags:
  - parenting
  - baby-data
  - machine-learning
  - jev
  - xgboost
  - typesafe-ai
---

## Background

Over the last four posts in this series, we have been trying to beat XGBoost on the classic binary classification version of my baby data problem: **will my baby fall asleep in the next 30 or 60 minutes?** We tried [traditional tree models](/blog/predicting-baby-sleep-with-tree-models), [TypeSafe AI's Jev](/blog/baby-sleep-prediction-jev), [NVIDIA's Kumo Tabular](/blog/baby-sleep-prediction-kumo), and even [fine-tuned TabICL on a shiny new Mac Studio](/blog/baby-sleep-prediction-tabicl). Every time, we learnt heaps — and every time, we couldn't quite cleanly beat a well-fed tree model on a straightforward yes/no tabular task. And it's kind of fair, system one models aren't really designed for this purpose.

So I decided to change the problem to something much closer to the hairy, real-life decisions we actually solve at work. Instead of a single binary flag, what if we turn it into a **multiclass + timing** problem:

- **What is the next thing for my baby?** A `nap`, a `nappy_change`, a `breastfeed`, or `play` (meaning no logged care event in the next 30 minutes).
- **When will it happen?** Both how long until the next care event starts (`0–15 min`, `15–30 min`, `30–60 min`, or `>60 min`), and — if she is already mid-nap or mid-breastfeed — how many minutes remain in the current session (`0–5 min`, `5–15 min`, `15–30 min`, or `>30 min`). [Note: we had to make it which time will it be in because jev can only do Choice or Noul answers]

To keep the comparison crystal clear this time, I dropped LightGBM, random forest, Kumo, and TabICL and made it a straight head-to-head: **XGBoost vs. Jev** — tree-based vs. decision model. I had high hopes that a messier, multi-part problem like this might finally be where Jev and System One models shine. Let's see what happened!

## The problem set up

### The data and feature set

Starting from the `ml.ml_activity_events` timeline in [dbt-baby-data](https://github.com/nikicrow/dbt-baby-data/blob/main/ml/notebooks/09_jev_vs_xgboost_hillclimb.ipynb), we have **11,254 logged events** across Ember and Imogen (`4,118` nappy changes, `3,833` breastfeeds, `2,025` naps, `1,190` night sleeps, and `88` bottle/solid `other_feed` events). Sampling the timeline every ten minutes (skipping gaps over 6 hours, conflicting simultaneous starts, and split boundaries) produces **86,990 point-in-time snapshots**.

Every snapshot is scored on up to three targets:

1. **`next_activity`** (`nap`, `nappy_change`, `breastfeed`, `play`): the first logged care event within 30 minutes of the **anchor** — where the anchor is _now_ if the baby is awake between events, or _when the current nap or breastfeed finishes_ if one is in progress.
2. **`time_to_next`** (`0_to_15`, `15_to_30`, `30_to_60`, `over_60`): how many minutes after the anchor the first care event begins.
3. **`ending`** (`0_to_5`, `5_to_15`, `15_to_30`, `over_30`, plus MAE in minutes): how much time is left in an ongoing daytime sleep or breastfeed.

We started from the **14 baseline features** in notebook 08 (age, local hour, elapsed minutes, current state flags, and minutes-since-start + 3-hour counts for each event type), then built out **44 strictly-causal personal routine features** (plus 13 causal 30-day survival/transition priors = **57 features** for the strongest XGBoost baseline):

- **True recency:** actual wake window (`minutes_since_sleep_end`, not just sleep start!), minutes since last completed breastfeed ended, and last session durations.
- **Today & 24-hour context:** minutes since morning wake, naps/feeds/nappies so far today, 24-hour sleep totals, and `other_feed` (bottle/solid) recency.
- **Rolling 14-day personal baselines & ratios:** each baby's own typical wake window, feed interval, nappy interval, nap length, and breastfeed length over the previous 14 days — plus where she currently sits as a ratio (`wake_window_ratio`, `feed_interval_ratio`, `nappy_interval_ratio`, `elapsed_vs_typical_session_ratio`).
- **Conditional session survival:** among this baby's past 30-day naps or feeds that lasted _at least_ as long as the current one, how much longer did they typically continue?

### Training, validation, and hold-out splits

The split is strictly **chronological within each baby** — 70% `train`, 15% `val`, 15% `test`:

| Split                      | Rows (`next_activity` / `ending`) | Baby 1 age range | Baby 2 age range |
| -------------------------- | --------------------------------: | ---------------- | ---------------- |
| `train`                    |                   32,675 / 14,735 | 16 – 259 days    | 1 – 179 days     |
| `val`                      |                     6,515 / 1,871 | 260 – 312 days   | 180 – 218 days   |
| `test` _(locked hold-out)_ |                     6,373 / 1,862 | 313 – 365 days   | 219 – 257 days   |

<!--
Notice how much the babies grow across splits — `test` is completely unseen older months where naps and breastfeeds are rarer (`play` climbs from 29% in `train` to 50% in `test`) and naps last longer. -->

<!-- To make sure neither model could cheat or peek at the future:

- **Hard test-set lock:** `select_eval_panel` literally refuses to touch `test` unless `allow_test=True`. All 10 hill-climb iterations ran on a fixed **800-row validation panel** spread proportionally across all 92 validation baby-days. The `test` set (`n=1,200` across all 92 unseen test baby-days) was unlocked **once** at the very end with frozen winners.
- **50/50 truncated-future causality checks:** we wrote an automated self-test that picks random timestamps, deletes all events after `prediction_time` (and wipes any ongoing `end_time > prediction_time`), recomputes every feature, and asserts exact equality. Rolling 30-day routine priors use a 60–90 minute causal buffer so no overlapping target window can ever leak backwards.
- **Train-only fitting everywhere:** every XGBoost model, Top-K feature ranking, KNN few-shot retrieval pool (with a strict 2-hour trailing lag inside `train`), calibration head, and F1 threshold multiplier was fitted **strictly on `train`**. -->

## The hill climb

To run this fast without burning through cloud tokens, I used Gemini as the research/hypothesis layer and dispatched the coding and experiment runs to local **Muse Glimmer 1.5** running on my Mac Studio, while calling TypeSafe's Jev API (`jev-1.14.0` for iterations 0–5, then `jev-1.16.0` from iteration 6A onwards) with deterministic per-row caching. The entire 10-iteration hill climb _plus_ the blind test evaluation cost just **$1.93** in Jev API credits.

### The metrics that steered every iteration

We logged **eight metrics** on every iteration for every target:

- **Precision, Recall, and Macro F1** — how well the model's hard predicted class performs, weighting rare classes like `nap` (6% of rows) equally with common ones like `play` (50%).
- **Macro AUROC and Macro AUPRC** — how cleanly the predicted probabilities _rank_ true events ahead of non-events across every threshold.
- **Multiclass Brier score and Log Loss** — how honest and well-calibrated the probabilities themselves are (lower is better).
- **MAE (minutes)** for `ending` — practical real-world error in minutes remaining.

Reading those metrics _together_ turned out to be the superpower of the whole hill climb. Every single time a model scored strangely, the gap between ranking (AUROC) and calibration (Brier / Log Loss) told us what to fix next.

![Hill-climb progression from Iteration 0 to Iteration 8 on validation (n=800) and final generalization on the unseen blind test set (n=1,200) across all three targets, comparing best Jev against baseline 14-feature XGBoost and 57-feature engineered XGBoost.](/blog/baby_data_part5_hillclimb_trajectory.png)

_The full validation hill-climb trajectory (`I0–I8`) and the jump onto the unseen blind `test` set (`n=1,200`). Watch what happens at the dashed vertical line: XGBoost drops on older test ages, while Jev climbs straight past it._

Here is what each iteration tested and what the metrics told us:

- **Iter 0 (Baseline parity — raw JSON Jev vs. 14-feature XGBoost):** Raw Jev started out super bad on `next_activity` (**0.293 AUROC**, **0.156 F1** vs. XGBoost's `0.816` / `0.516`). Checking per-state predictions exposed why: during an ongoing breastfeed or nap, Jev was echoing the _current_ activity instead of predicting what happens _after_ it ends — and `minutes_since_sleep` measured sleep _start_ instead of wake-up time. Oops.
- **Iter 1 (44 strictly-causal features + explicit anchor + renamed `no_care_event_within_30m`):** Fixing those two framing bugs and adding true wake windows + 14-day personal ratios produced a huge leap: Jev `next_activity` AUROC jumped **0.293 → 0.739**, and `ending` AUROC jumped **0.647 → 0.776** (already beating engineered XGBoost on MAE: `35.7` vs `36.1` min!). But `ending` Log Loss exploded to **7.27** — the metrics immediately flagged that Jev was spitting out exact `0.00` probabilities on 47% of rows. A bit cocky Jev.
- **Iter 2 (Feature text verbosity sweep):** Holding the exact same features fixed, we tested four text styles: `terse_kv` (`0.171` F1), `structured_json` (`0.213`), **`concise_narrative` (`0.498`)**, and `verbose_narrative` (`0.444`). Clear inverted-U: pre-computed human ratios (_"Awake 1h 45m, 85% of her typical 2h wake window"_) crushed raw numbers and abbreviations, while long prose diluted attention, worsened overconfidence, and cost 23% more tokens.
- **Iter 3 (Top 5 vs. Top 10 vs. Top 15 vs. All 44 features, ranked strictly on `train`):** Cutting clutter to **Top 10** lifted zero-shot Jev `next_activity` F1 to **0.519** (already beating baseline XGBoost!) and `time_to_next` F1 to **0.407** (beating every XGBoost variant!) while cutting tokens by 19%. The one catch: consensus Top-10 dropped the 3 session-duration features, which screwed up our `ending` prediction (that's the dip at `I3` in the chart above). Restoring just those 3 facts fixed `ending` immediately.
- **Iter 4 (Recent data vs. full history):** A fascinating divergence between model families. **Jev** peaked sharply on **7–14 days** of rolling personal baselines (`0.511` F1) and collapsed both with no history (`3h only`: `0.238`) and with expanding all-history (`0.342` — irrelevant newborn medians poisoned a 9-month-old's ratios). **XGBoost** needed ≥30 days for F1 and full history (60,765 rows) for calibration. On 14-day recent data, Jev beat XGBoost on every single target.

![Two controlled validation experiments: Iter 2 feature text verbosity showing an inverted-U peak at Concise Narrative, and Iter 4 recent data vs full history showing Jev peaking at 7–14 days while XGBoost prefers 30 days to full history.](/blog/baby_data_part5_verbosity_and_history.png)

_Left: Concise narrative hits the sweet spot between cryptic KV pairs and bloated prose. Right: Jev thrives on recent 7–14 day personal routines and degrades on stale newborn history, whereas XGBoost leans on larger historical volumes._

- **Iter 5 (Causal 30-day priors + KNN few-shot retrieval):** Dumping raw `%` historical transition rates into text actually _hurt_ zero-shot Jev (it made it anchor on `play` and stop predicting rare naps). Giving Jev the **6–10 most similar recent moments** from that baby's `train` history did the opposite — rocketing zero-shot `next_activity` AUROC to **0.811** (and `nap` AUROC to **0.937**, matching engineered XGBoost!).
- **Iter 6A (Weighted KNN-10 + Parallel `Choice` & `Noul` decomposition + `jev-1.16.0`):** Because TypeSafe Jev evaluates multiple questions on the same state in parallel (and output tokens are free!), we added binary `Noul` questions for `next_activity` and **cumulative ordinal `Noul`s** (`≤5m`, `≤15m`, `≤30m` for `ending`; `≤15m`, `≤30m`, `≤60m` for `time_to_next`). That single change crushed Jev's `ending` Log Loss from **7.27 → 0.944** and Brier to **0.511** — beating engineered XGBoost _zero-shot_! Switching from `jev-1.14.0` (`jev-latest`) to `jev-1.16.0` (`jev-preview`) added another clean bump across all three targets.
- **Iter 6B–9 (Pure-Jev per-baby calibration & multi-view heads):** Running Jev on 2,000–4,000 recent `train` rows (with strictly causal trailing KNN) let us fit a lightweight regularized logistic head over **only Jev's own outputs** (zero raw tabular features, zero trees). Residual error analysis showed Jev was already beating 57-feature XGBoost on Baby 2 (`0.566` vs `0.542` F1) and lagging on Baby 1 only because the two babies had opposite base rates (Baby 1: 38.9% nappy / 11.5% breastfeed vs. Baby 2: 21.0% nappy / 22.4% breastfeed) and we hadn't mentioned `other_feed` (bottle/solid feeds). Adding per-baby hierarchical shrinkage and explicit `other_feed` context (`View 4`) closed the gap and pushed `ending` to **0.557 F1 / 0.882 Log Loss / 32.9m MAE** on validation.

## The champion

With our winning configurations frozen strictly on validation, we unlocked the blind hold-out **`test` set** (`n=1,200` across 92 completely unseen baby-days) **once**.

**Wooo — Jev wins!** And not just against the 14-feature baseline XGBoost: **pure Jev beat every single XGBoost model — including the strongest 57-feature, 60,765-row engineered XGBoost — on 22 out of 22 metrics across all three targets.**

![Blind hold-out test comparison (n=1,200) comparing Jev baseline, XGBoost 14-feature baseline, XGBoost 57-feature engineered, Jev V4 Zero-Shot, Jev V4 1-Call Fine-Tuned, and Jev 3-View Fine-Tuned across Macro F1, Macro AUROC, and Brier score for all three targets.](/blog/baby_data_part5_blind_test_comparison.png)

_Blind hold-out `test` results (`n=1,200`, outlined bar = winner). Even pure zero-shot Jev (`Jev V4 Zero-Shot`, zero label training!) beat 57-feature XGBoost on `next_activity` AUROC and crushed it on `ending`._

| Target              | Model (`test`, `n=1,200`)              |      Prec |    Recall |      F1 ↑ |   AUROC ↑ |   AUPRC ↑ |   Brier ↓ | Log Loss ↓ | MAE (min) ↓ |
| ------------------- | -------------------------------------- | --------: | --------: | --------: | --------: | --------: | --------: | ---------: | ----------: |
| **`next_activity`** | XGBoost Baseline (14)                  |     0.432 |     0.501 |     0.440 |     0.760 |     0.491 |     0.636 |      1.094 |           — |
|                     | XGBoost + Priors (57, full)            |     0.522 |     0.573 |     0.537 |     0.808 |     0.575 |     0.567 |      0.975 |           — |
|                     | Jev Baseline (`iter0`)                 |     0.163 |     0.226 |     0.173 |     0.336 |     0.205 |     0.774 |      1.560 |           — |
|                     | Jev V4 Zero-Shot (`blend`)             |     0.494 |     0.635 |     0.502 |     0.814 |     0.566 |     0.680 |      1.226 |           — |
|                     | Jev V4 1-Call Fine-Tuned               |     0.526 |     0.652 |     0.542 |     0.823 |     0.587 |     0.593 |      1.020 |           — |
|                     | **Jev 3-View Fine-Tuned**              | **0.552** | **0.664** | **0.573** | **0.830** | **0.617** | **0.559** |  **0.955** |           — |
| **`time_to_next`**  | XGBoost Baseline (14)                  |     0.367 |     0.301 |     0.261 |     0.623 |     0.365 |     0.747 |      1.467 |           — |
|                     | XGBoost + Priors (57, full)            |     0.412 |     0.343 |     0.299 |     0.662 |     0.407 |     0.719 |      1.426 |           — |
|                     | Jev V4 1-Call Fine-Tuned (`f1opt`)     |     0.413 |     0.386 |     0.377 |     0.670 |     0.408 |     0.710 |      1.376 |           — |
|                     | **Jev 3-View Fine-Tuned (`f1opt`)**    | **0.435** | **0.407** | **0.401** | **0.678** | **0.415** | **0.691** |  **1.327** |           — |
| **`ending`**        | XGBoost Baseline (14)                  |     0.614 |     0.511 |     0.535 |     0.732 |     0.534 |     0.528 |      0.980 |        39.2 |
|                     | XGBoost + Priors (57, full)            |     0.470 |     0.498 |     0.475 |     0.780 |     0.553 |     0.538 |      0.998 |        39.4 |
|                     | Jev V4 Zero-Shot (`noul`)              |     0.483 |     0.506 |     0.482 | **0.832** |     0.592 |     0.447 |      0.872 |        33.8 |
|                     | **Jev V4 1-Call Fine-Tuned (`f1opt`)** |     0.614 |     0.572 | **0.571** | **0.832** | **0.597** | **0.416** |  **0.799** |    **32.9** |
|                     | **Jev 3-View Fine-Tuned (`f1opt`)**    | **0.671** | **0.574** |     0.561 |     0.830 |     0.592 |     0.425 |      0.818 |        33.4 |

Paired baby-day bootstrap 95% confidence intervals (1,000 resamples) confirm that the wins over 57-feature XGBoost are statistically significant on `next_activity` AUROC (`+0.004` to `+0.038`), `time_to_next` Brier and Log Loss, and `ending` AUROC (`+0.021` to `+0.079`), Brier (`−0.151` to `−0.073`), and Log Loss (`−0.250` to `−0.107`).

### Why did Jev win?

AI told me there were four reasons explain why Jev finally pulled decisively ahead of XGBoost:

1. **Babies grow out of old routines, and XGBoost gets stuck in the past.**
   Because the test set is strictly _later in time_, the babies are older on `test` (10–12 months for Baby 1, 7–8.5 months for Baby 2) than anything either model saw during training. Decision trees learn hard cutoffs from past ages (like _"awake > 120 mins → nap"_), so when the babies outgrew those cutoffs, 57-feature XGBoost dropped sharply (`next_activity` AUROC `0.835 → 0.808`, `ending` AUROC `0.821 → 0.780`, MAE `33.4 → 39.4` min). We fed Jev **relative 2-week ratios** instead (_"85% through her usual wake window from the last 14 days"_). That means the exact same thing at 6 months and 11 months — so Jev didn't break as the girls grew, and actually got _better_ on `test`.

2. **Jev understood that time buckets are in order, and answered all the questions together.**
   XGBoost trained three separate models that couldn't talk to each other, and treated `0–5 min`, `5–15 min`, `15–30 min`, and `30+ min` like four unrelated labels (as if they were apple, banana, car, dog). For Jev, we broke timing into ordered yes/no `Noul` questions (_"Ends within 5 min? Within 15 min? Within 30 min?"_) and asked "what's next?" and "when?" in the same single call. Those answers naturally reinforced each other — Jev's confidence that _some_ care event happens within 30 minutes directly sharpened its `play` vs. care-event prediction.

3. **We gave Jev a 10-example "cheat sheet" of similar moments from that specific baby.**
   Out of the box, Jev only has general common sense about babies — it doesn't know _your_ baby's specific quirks (like always wanting a nappy change right after waking, or rarely napping after 4pm). Pulling the 10 most similar past moments from that baby's recent `train` history gave Jev both general common sense _and_ each baby's personal habits.

4. **A tiny softening calibration per baby fixed Jev's overconfidence and combined its answers.**
   Raw Jev was already good at judging what was likely, but it was too extreme with its percentages (saying `0%` or `95%` when `6%` or `78%` was more realistic) and didn't know each baby's overall logging mix. Fitting a lightweight regularized logistic layer strictly on `train` — using **only Jev's own parallel `Choice` and `Noul` outputs**, never raw tabular features or trees — did three things: it softened extreme probabilities (slashing Brier and Log Loss), learned how to combine Jev's multiple parallel answers per row (which re-ordered rows and lifted AUROC), and added a gentle per-baby offset with shrinkage (nudging class decision boundaries and lifting Macro F1).

## The conclusion

**WINNER: Jev!!**

I think this proves that Jev (and System One decision models) can be used for messy, real-world multiclass + timing problems — not just as a fun demo, and not just matching a weak baseline, but cleanly beating a heavily feature-engineered XGBoost model on an unseen future test set where routines are actively drifting.

My favourite point on why it won was the fact that the multicass problem is actually multiclass for Jev compared to being treated as seperate problems for tree based models.

All of the code, experiment scripts, and executed notebook are in [notebook 09 of `dbt-baby-data`](https://github.com/nikicrow/dbt-baby-data/blob/main/ml/notebooks/09_jev_vs_xgboost_hillclimb.ipynb).

So — now shall we try productionising it in the baby data app?
