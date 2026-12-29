---
title: "Part 6: Benchmarking 10 Models Across Sleep, Feeds, and Nappies — Trees vs. Tabular Foundation Models vs. LLMs"
slug: "baby-forecast-benchmarks"
date: 2026-12-29
category: AI
excerpt: "I built a multi-task eval harness over 11,254 real baby care events and benchmarked XGBoost, LightGBM, Random Forest, Causilo 1.5, TabICL, Kumo Tabular, Jev, and local Muse Glimmer 1.5 across 8 parenting questions."
published: true
tags:
  - parenting
  - baby-data
  - machine-learning
  - evals
  - xgboost
  - causilo
  - tabicl
  - kumo
  - jev
  - local-ai
---

## Background

Every new parent asks the same handful of high-stakes questions all day long: *Is she about to fall asleep? If I put her down now, is this a 25-minute catnap or a 90-minute stretch where I can actually shower? Am I walking into a wet nappy or a blowout? Are we in for a rough night?*

Because we've logged every sleep session, feed, and nappy change for both of our daughters — **Ember** (6,165 events from Sept 2023 to Aug 2024) and **Imogen** (5,089 events from Mar to Nov 2026) — inside our [dbt-baby-data](https://github.com/nikicrow/dbt-baby-data) PostgreSQL warehouse, we have a rich, messy, deeply real-world event timeline to put modern forecasting models through their paces.

Over the first five posts in this series, we kept tackling one problem at a time: first binary sleep onset with [tree models](/blog/predicting-baby-sleep-with-tree-models), [TypeSafe AI's Jev](/blog/baby-sleep-prediction-jev), [NVIDIA's Kumo Tabular](/blog/baby-sleep-prediction-kumo), and [fine-tuned TabICL](/blog/baby-sleep-prediction-tabicl), and then a head-to-head hill-climb of Jev vs. XGBoost on predicting the next activity and its timing.

That single-task focus taught us a lot, but it also exposed a big blind spot: **one task hides huge differences between model families.**

A model that nails 60-minute sleep onset can whiff on nap duration or diaper content. A zero-shot model can rank outcomes surprisingly well (high ROC-AUC) while getting hammered on calibration (high Brier score and ECE). And with a wave of new **tabular foundation models** (`Causilo 1.5`, `TabICL`, `Kumo Tabular`) and fast **local reasoning LLMs** (`Muse Glimmer 1.5` running on my Mac Studio) arriving every few weeks, I wanted one reusable, leak-free evaluation harness to answer a broader question:

**Across all the real questions parents actually care about, which model family actually wins?**

> **Making it fair across model families:** Gradient-boosted trees do continuous regression natively, while System One (`Noul`, `Choice`, `Score`) and LLMs output discrete probabilities. To keep every model 100% head-to-head on identical targets, we standardized all duration and count questions onto **ordinal buckets** — scoring both the full probability distribution (Log Loss, Brier Skill, Ranked Probability Score) and derived continuous error (MAE via training-split bucket medians).

---

## The Benchmark Harness

### A unified event table in dbt (`ml.ml_benchmark_events`)

Our earlier ML table (`ml.ml_activity_events`) collapsed every nappy change into a single label and dropped feeding durations. So we added a new dbt table model, `ml.ml_benchmark_events` (**11,254 rows**, verified by 10 dbt data tests), unifying merged sleep blocks, feeding sessions (type, starting side, duration, volume), and diaper events with explicit `has_urine`, `has_stool`, and `event_subtype` (`wet_only`, `dirty_only`, `mixed`, `dry`). Every benchmark run reads from a single frozen local dev parquet snapshot so models never score shifting data.

One real-world quirk immediately showed why inspecting the data matters: in Imogen's logs, almost every poop is recorded as `mixed` (**937 mixed** vs. only **5 `dirty_only`**), whereas Ember has **625 `mixed`** and **107 `dirty_only`**. Framing diaper content around **`has_stool` (dirty or mixed) vs. wet-only** keeps the task balanced and meaningful for both babies.

### The 8 tasks (17 probability targets across 5 parenting domains)

| Task | Domain | Targets & Output Type | Parent Question |
| --- | --- | --- | --- |
| `sleep_onset` | Sleep | `sleep_within_30m`, `sleep_within_60m` (binary / `Noul`) | Will an awake baby fall asleep in the next 30 or 60 minutes? |
| `nap_duration` | Sleep | `nap_length_bucket`: `<35m` / `35–75m` / `>75m` (ordinal / `Score`) | At nap start, is this a catnap, normal nap, or long nap? |
| `night_outlook` | Sleep | `first_stretch_ge_4h` (binary), `night_wakings_bucket`: `0` / `1` / `2` / `3+` (ordinal) | At bedtime, will the first stretch hit 4h and how many wakings tonight? |
| `diaper_stool_risk` | Diaper | `contains_poop` (binary / `Noul`) | At a nappy change, does it contain poop vs. wet-only? |
| `diaper_horizon` | Diaper | `pee_within_60m`, `poop_within_120m` (binary / `Noul`) | Will she pee in the next 60m or poop in the next 2 hours? |
| `feeding_suite` | Feeding | `feed_length_bucket`: `<10m` / `10–25m` / `>25m` (ordinal), `cluster_feed_within_60m` (binary) | At feed start, quick snack or full feed — and cluster-feed risk within 60m? |
| `next_hour_checklist` | Care Plan | `sleep_60m`, `feed_60m`, `pee_60m`, `poop_60m` (4 parallel `Noul`s) | Independently, which care events will happen in the next hour? |
| `activity_transitions` | Part 5 Anchor | `next_activity` (4-way `Choice`), `time_to_next` (ordinal), `ending` (ordinal) | What happens first in 30m, when does it start, and when does the current session end? |

### The 54 strictly-causal features

Every model sees the same point-in-time state — tabular models get a 54-column numeric vector, while System One (`Jev` / `OneJev`) and LLMs (`Muse Glimmer 1.5`) get a compact JSON rendering of the exact same state (never baby names, calendar dates, or future timestamps):

- **Age & Circadian (7):** `age_days`, local clock hour, `sin/cos` hour encoding, day of week, weekend, and night-hours flag.
- **Current Activity State (4):** whether she is currently awake, napping, or breastfeeding, plus elapsed minutes.
- **Sleep History (10):** minutes since last sleep start/end, last sleep duration & night flag, minutes since morning wake, naps & nap minutes today, 24h sleep total, and last night's total sleep & waking count.
- **Feeding History (9):** minutes since last feed start/end, last feed duration, bottle vs. breast, starting breast side, feeds in the last 3h / today / 24h, and 24h feed minutes.
- **Diaper History — Pee & Poop Separated (9):** minutes since last nappy, last pee, and last poop; 3h / today / 24h nappy, pee, and poop counts.
- **Causal 14-Day Personal Routine Baselines (12):** strictly causal sliding-window medians (`[t - 14d, t]`) for wake window, nap duration, feed interval, feed duration, nappy interval, and poop interval — plus live progress ratios (`wake_window_ratio`, `feed_interval_ratio`, `poop_interval_ratio`, `recent_14d_poop_rate`).
- **Sequence Context (3):** minutes since any event and last two event codes (plus the last 5 causal events formatted as short text for Jev and Muse Glimmer).

### Evaluation hygiene, baselines & model adapters

- **Zero leakage:** Event-triggered tasks (`nap_duration`, `night_outlook`, `diaper_stool_risk`, `feeding_suite`) strictly exclude any event at `timestamp == t`, verified by causality unit tests that mutate the triggered event and delete all future rows to assert zero feature change.
- **Chronological 70 / 15 / 15 splits per baby:** Any row whose label horizon crosses a split boundary is dropped, and the `test` split stays locked behind `allow_test=True` while iterating on `val`.
- **Two honest non-ML floors:** Alongside a flat `Class Prior`, we include `ToD×Age Prior` — a 24-cell smoothed lookup of *3-hour time-of-day × 3 age stages* (`0–3m`, `3–6m`, `6m+`). It answers a simple gut-check: *does an ML model actually beat a static baby routine chart?*
- **One unified adapter contract across 5 families:** Classical trees (`XGBoost`, `LightGBM`, `Random Forest`), pretrained tabular foundation models (`Causilo 1.5`, `TabICL`, `Kumo Tabular`), System One (`Jev`, plus local `OneJev` support), local open-weight LLM (`Muse Glimmer 1.5` 30B Q4_K via `llama-server` with strict JSON Schema output), and baselines. PyTorch tabular foundation models run in isolated child processes to avoid macOS LightGBM/PyTorch OpenMP deadlocks, and every prediction is content-addressed cached on disk.
- **Proper scoring rules:** Every target is scored on **ROC-AUC**, **Brier Skill Score (BSS)** and **Log-Loss Skill** (normalized against the base rate so tasks with totally different class balances aggregate fairly), **ECE (Expected Calibration Error)**, **Ranked Probability Score (RPS)** for ordinal targets, **PR-AUC**, **Macro F1**, and **paired baby-day block bootstrap** confidence intervals.

---

## The Results

Explore the interactive validation results below. Use the top toggle to switch between the **All 10 Models panel** (`n=50/task`, which includes local 30B **Muse Glimmer 1.5** running at ~12s/row on my Mac Studio) and the **9-Model Full-Coverage panel** (`n=150/task`, where every one of the 17 targets has full multi-class coverage). Switch across all six metrics, click any legend item to isolate models, and hover bars or dots for per-target details.

<div style="margin: 24px 0;">
  <iframe
    id="baby-benchmark-chart"
    src="/blog/baby-forecast-benchmark-chart.html"
    style="width: 100%; border: 0; height: 2140px; display: block; background: transparent;"
    loading="lazy"
    title="Baby Forecast Benchmark — Performance by Task and Model"
  ></iframe>
</div>

### What jumped out across the tasks

- **Sleep timing and feed length are very predictable; poop timing over a window is genuinely noisy.** Top models hit `0.95–0.98` ROC-AUC on 60-minute sleep onset and `0.91` ROC-AUC on feed duration. Predicting *whether* a poop happens in the next 1–2 hours hovers near `0.55–0.66` ROC-AUC — yet predicting *whether an actual nappy change contains poop* (`diaper_stool_risk`) jumps all the way to `0.78` ROC-AUC.
- **Zero-shot Muse Glimmer 1.5 beat zero-shot Jev — and surprised the tabular FMs on a few tasks.** On the matched `n=50` panel, local `Muse Glimmer 1.5` (`reasoning_effort=low`) beat raw zero-shot `Jev` by **+0.076 Mean ROC-AUC** (`0.698` vs. `0.622`) and **+0.068 Macro F1** (`0.496` vs. `0.428`), even outranking TabICL, Kumo, and Causilo zero-shot on `sleep_within_60m` (`0.883`), `pee_60m` (`0.810`), and `next_activity` (`0.776`). Meanwhile, Jev ran all 17 targets in seconds for `$0.05` and took #1 ROC-AUC on `night_wakings_bucket` (`0.827` on `n=150`).
- **Calibration is the biggest gap between zero-shot and supervised / in-context models.** Both `Muse Glimmer` and `Jev` sit around `0.20–0.21` ECE — their raw probabilities are overconfident relative to empirical base rates, pulling Brier Skill negative even when their ranking is genuinely useful.
- **`ToD×Age Prior` proves recent history matters.** The static routine chart easily beats a flat prior wherever age drift is huge (`night_outlook`, `feeding_suite`), yet ML models beat it decisively across almost every task — real-time recent events matter far more than the clock alone.

---

## The Winner

Going into this benchmark, my default bet was that **XGBoost** would comfortably sweep a 54-feature, mid-sized real-world tabular dataset. Instead, it turned into a genuine photo finish between **XGBoost** and the new wave of **pretrained tabular foundation models** — led by **Causilo 1.5** (`nums-ai/causilo-1.5`) and **TabICL**.

Look at the full-coverage `n=150/task` leaderboard across all 17 targets:

| Model | Family | Mean BSS ↑ | Mean LL Skill ↑ | Mean ROC-AUC ↑ | Mean ECE ↓ | Mean Macro F1 ↑ |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| **XGBoost** | tabular | **+0.1438** | +0.1248 | 0.7400 | 0.0930 | 0.5682 |
| **Causilo 1.5** | tabular FM | +0.1332 | **+0.1290** | 0.7415 | **0.0702** | 0.5423 |
| **TabICL (MPS)** | tabular FM | +0.1144 | +0.1187 | **0.7502** | 0.0803 | 0.5432 |
| **LightGBM** | tabular | +0.1017 | +0.0197 | 0.7397 | 0.1034 | **0.5718** |
| **Kumo Tabular** | tabular FM | +0.0940 | +0.0951 | 0.7442 | 0.0882 | 0.5352 |
| **Random Forest** | tabular | +0.0697 | +0.0516 | 0.7452 | 0.1035 | 0.5566 |
| **ToD×Age Prior** | baseline | -0.0540 | -0.0644 | 0.5384 | 0.1010 | 0.3718 |
| **Jev (zero-shot)** | system one | -0.8003 | -0.5336 | 0.6379 | 0.1981 | 0.4569 |
| **Class Prior** | baseline | -0.9423 | -0.6348 | 0.5000 | 0.1252 | 0.3125 |

Look closely at the bottom-right green zone of the scatter plot at `n=150`: **all three tabular foundation models (`Causilo 1.5`, `TabICL`, and `Kumo Tabular`) beat both XGBoost and LightGBM on overall calibration (ECE) and overall Mean ROC-AUC** — completely out of the box, with zero hyperparameter tuning, and using only a 1,024-row context window (compared to up to 35,000 training rows for the trees).

So who takes the crown?

- **Best all-round practical winner — XGBoost:** Still #1 on Mean Brier Skill (`+0.1438` at `n=150`), trains and scores all 17 targets in **9.6 seconds on CPU**, and remains strongest on the large tick-based sleep datasets (24k+ rows). If I'm shipping a lightweight model into my baby-tracking app today, XGBoost is still the cleanest default.
- **Breakout surprise (best calibration & Log Loss) — Causilo 1.5:** Takes **#1 overall Log-Loss Skill (`+0.1290`)** and **#1 Calibration (`ECE 0.0702`)** with zero tuning, winning `nap_duration`, `contains_poop`, and `feed_60m` outright.
- **Best overall ranking — TabICL:** Takes **#1 Mean ROC-AUC (`0.7502`)** and #2 Calibration (`ECE 0.0803`), shining on ordinal and activity-transition targets (`first_stretch_ge_4h`, `next_activity`, `time_to_next`).
- **Fastest tabular FM — Kumo Tabular:** Beat both XGBoost and LightGBM on Mean ROC-AUC (`0.7442`) and ECE (`0.0882`) while finishing all 17 targets in just **66 seconds on CPU**, winning `feeding_suite`.

And for the **zero-shot models (`Muse Glimmer 1.5` and `Jev`)**: raw zero-shot probabilities still lose on Brier and Log Loss, *but* their ranking already shows real domain intuition without seeing a single training row. Next up on this benchmark: adding a lightweight post-hoc calibration layer for Jev and Muse Glimmer, and running the **cross-baby transfer** track (train on Ember, evaluate cold-start on Imogen) where foundation and zero-shot models should have their biggest advantage.
