---
title: "Part 4: I bought a Mac Studio to fine-tune a baby model. Did it help?"
slug: "baby-sleep-prediction-tabicl"
date: 2026-12-02
category: AI
excerpt: "TabICL learned from my baby data without retraining. Then I tried fine-tuning it on my new 64 GB Mac Studio. TLDR: It was probs a waste to buy the mac lol."
published: false
tags:
  - parenting
  - baby-data
  - machine-learning
  - tabicl
  - local-ai
---
In our next attempt at beating the old tree based ML with some fancy new transformer type model, we try out TabICL!
TabICL explores an interesting idea: a model pretrained on synthetic tables can classify new tabular data using labelled examples as context, without retraining its weights for each dataset.

Its central trick, in the original paper's architecture, is to compress every row into a vector of 512 numbers, regardless of the number of columns. First, it represents each cell using statistical context from its column. Then, a transformer learns interactions between the cells in a row. Four learned summary tokens collect that information into the final row vector. A separate transformer combines those representations with the supplied labels to predict classes for new rows.

This raised a question for us: **what kind of “meaning” survives that compression?** Income, temperature, and whether my bub is going to have a nap soon represent very different things. TabICL’s approach assumes that useful statistical patterns can transfer across domains. Its vectors capture information useful for prediction, but that doesn’t necessarily imply understanding what the columns represent. It's very bizarre to me that this can work.

We also realised that **column order can affect predictions**, even when training and test columns are reordered consistently. TabICL uses positional information to distinguish columns with similar distributions. Averaging predictions across shuffled column orders reduces this sensitivity, but does not guarantee complete invariance.

The paper reports accuracy comparable to TabPFNv2 overall and speeds up to ten times faster, with promising results on larger datasets. Our takeaway is that learned representations can make tabular prediction more reusable and efficient, while leaving open questions about what they preserve, what they discard, and how well they transfer to nap times.

Also another thought, I wonder how you can have a clear idea of why the model predicted something? As in model explainability? Seems like it might be tricky.

Source: [*TabICL: A Tabular Foundation Model for In-Context Learning on Large Data*](https://arxiv.org/pdf/2502.05564).

That describes the original paper. The experiments below use the newer **v2 classifier checkpoint**, pinned to a specific revision. The [official repository distinguishes the versions](https://github.com/soda-inria/tabicl); the original paper's benchmark numbers aren't results from my baby experiment.

## First, give it some baby data

In [part one](/blog/predicting-baby-sleep-with-tree-models), I trained tree models to predict whether my baby would **start a sleep within the next 30 or 60 minutes**. Then came [Jev](/blog/baby-sleep-prediction-jev) and [Kumo Tabular](/blog/baby-sleep-prediction-kumo). Kumo got interesting results, but my lightweight laptop was having a very bad time.

TabICL was the next experiment. Notebook 06 starts with frozen pretrained weights: give it labelled historical rows, then ask for probabilities on later rows. Calling `fit` supplies the context and fits preprocessing; it doesn't update the neural weights. There is still learning from my examples happening at prediction time, even though there is no gradient-based training on them.

The snapshot used here has **23,188 training rows and 4,997 validation rows**, with a separate test split. These are chronological splits. The outcome is sleep *starting* within the window, including a short nap that finishes inside it, rather than whether the baby will be asleep at exactly minute 30 or 60.

Here are the cached full-context TabICL results from notebook 06 on those validation rows. We used one ensemble member, so this is a modest configuration rather than an exhaustive search for TabICL's best score.

| Sleep starts within | PR-AUC ↑ | ROC-AUC ↑ | Brier score ↓ | Mean predicted probability | Actual positive rate |
| --- | ---: | ---: | ---: | ---: | ---: |
| 30 minutes | 0.5611 | 0.8517 | 0.2116 | 45.86% | 19.47% |
| 60 minutes | 0.7922 | 0.8672 | 0.2536 | 66.62% | 38.26% |

PR-AUC here means **average precision**: how well the scores rank the positive examples. ROC-AUC is another ranking measure. Brier score measures squared probability error, so lower is better.

The ranking is useful, but those probabilities are very optimistic about how much sleeping is about to happen. At 30 minutes, the average prediction is nearly 46%, while the observed rate is about 19%. At 60 minutes, it is about 67% against 38%. The model has high hopes for my baby lol.

For perspective, always predicting the observed validation prevalence would give Brier scores of **0.1568** and **0.2362**. That is a descriptive reference using the evaluation labels, not a deployable forecast. Still, TabICL's full-context Brier scores are worse than both references. Ranking likely naps and giving trustworthy probabilities are clearly different jobs.

For comparison, rerunning notebook 06's tree baselines on this same snapshot and validation split gives:

| Model | 30-minute PR-AUC ↑ | 30-minute Brier ↓ | 60-minute PR-AUC ↑ | 60-minute Brier ↓ |
| --- | ---: | ---: | ---: | ---: |
| TabICL, full context | 0.5611 | 0.2116 | 0.7922 | 0.2536 |
| LightGBM | 0.5561 | 0.1313 | 0.7857 | 0.1663 |
| XGBoost | 0.5309 | 0.1411 | 0.7602 | 0.1786 |
| Random forest | 0.5242 | 0.1303 | 0.7726 | 0.1628 |

TabICL actually has the highest average precision in this comparison, narrowly ahead of LightGBM. That's a point-estimate lead, not a demonstrated significant win. All three tree models have substantially lower probability error. These are the current snapshot's validation results, so they shouldn't be compared directly with the earlier posts' test scores.

## Enter the expensive new computer

I bought a **Mac Studio with 64 GB of unified memory** so we could do some local AI. 

After the Kumo experience, being able to try this locally without waiting 5 mins per prediction felt like progress all by itself. The fine-tuning ran super quickly. I don't have a reliable saved wall-clock measurement to attach to that impression, and the recorded run used **CPU with four threads**, so this isn't a benchmark of Apple's GPU.

But did the fine tuned model smoke the rest?

Not really, actually.

## What we fine-tuned

Notebook 07 runs a deliberately small experiment. We freeze the column and row modules and update only the final **in-context prediction stage**. That means we aren't retraining the entire network or changing the row encoder discussed above.

Each sleep horizon gets eight training episodes. An episode uses 256 labelled context rows and 128 query rows from different baby-days. AdamW updates the prediction stage with a learning rate of `1e-5`.

Checkpoint selection uses log loss on 256 sampled rows from later days *inside the training split*. The code includes whole-day gaps around the relevant boundaries. It can keep the original weights if no update helps. For this run, it selected **step 2 for 30 minutes** and **step 6 for 60 minutes**.

For the actual before-and-after comparison, both models receive the **same 768 labelled context rows** and predict the **same 4,997 validation rows**. This is the comparison that isolates the effect of updating the weights.

It is not directly interchangeable with the full-context experiment above. Notebook 06 supplies all training rows; notebook 07 uses a smaller context and different preprocessing/ensemble settings. Comparing their scores cannot tell us the effect of fine-tuning alone.

## The results: a little less wrong, not better at finding naps

| Sleep starts within | Model, with 768 context rows | PR-AUC ↑ | ROC-AUC ↑ | Brier score ↓ |
| --- | --- | ---: | ---: | ---: |
| 30 minutes | Frozen pretrained weights | 0.4673 | 0.8261 | 0.1317 |
| 30 minutes | Fine-tuned prediction stage | 0.4664 | 0.8259 | 0.1311 |
| 60 minutes | Frozen pretrained weights | 0.7411 | 0.8472 | 0.1630 |
| 60 minutes | Fine-tuned prediction stage | 0.7351 | 0.8460 | 0.1602 |

At 30 minutes, average precision falls by **0.0009**. At 60 minutes, it falls by **0.0060**. Neither is the exciting improvement I had imagined while buying the computer.

There is a small win in probability error. Brier improves at both horizons. The average 30-minute probability moves from **27.84% to 27.36%**, towards the actual **19.47%**. At 60 minutes, it moves from **46.81% to 44.57%**, towards **38.26%**. That is useful movement, although matching the average alone would not establish good calibration.

The notebook resamples whole baby-days because neighbouring prediction rows aren't independent. Its paired 95% bootstrap intervals for the change in average precision are **−0.0046 to +0.0033** at 30 minutes and **−0.0098 to −0.0006** at 60 minutes. The first spans zero; the second points to a small deterioration. Brier's change intervals are below zero at both horizons, supporting the modest improvement in probability error on this validation set.

For **Imogen**, the baby the app is intended to help with, the pattern is similar across her 2,398 validation rows. Average precision moves from **0.5003 to 0.4995** at 30 minutes and **0.7507 to 0.7464** at 60 minutes. Brier improves from **0.1270 to 0.1257** and **0.1541 to 0.1496**, respectively. The aggregate result isn't hiding a big ranking win for her.

These are validation results from one recipe and seed, not a fresh final test or proof that fine-tuning never works. The full-context pretrained model ranks better than either small-context version, but also has much worse probability error. 

There isn't one configuration here that wins at everything.

## Is this the same as tuning a tree model?

This was the bit that surprised me. I think I had mentally filed “fine-tuning” alongside “hyperparameter fine tuning XGBoost”. But they apparently change different things.

With **tree-model hyperparameter tuning**, I choose settings such as depth, learning rate and number of trees, train candidate models, and compare them on validation data. The fitted trees learn their splits and leaf values during training. The hyperparameter search chooses how that training happens.

With **neural fine-tuning**, I start with pretrained weights and change some of those weights using my own examples. That process also has hyperparameters: learning rate, number of updates, which layers to freeze, and how to sample training episodes. We chose one small recipe here; we didn't exhaustively tune that recipe.

And with **in-context learning**, the weights stay frozen while the labelled examples help establish the prediction task. TabICL was already using my baby data before I updated a single weight. Fine-tuning wasn't its first opportunity to adapt to the problem.

So yes, my tree-model intuition was mixing up hyperparameter search with weight updates. Neither guarantees an improvement on later data. Also, the tree baselines in this project use fixed starting settings, not a huge hyperparameter search, so I shouldn't retrospectively credit their results to one.

There is another detail here: **we selected checkpoints using log loss, while I was hoping to see a jump in average precision**. Those objectives aren't interchangeable. A model can improve probability estimates without improving their ranking. The small Brier gains alongside flat or worse average precision are consistent with that distinction, although this experiment doesn't isolate the reason.

Maybe a different learning rate, more episodes, a different context, or updating more of the network would help. Maybe the pretrained model is already getting most of the useful signal available in this setup. Eight steps on one seed can't settle that.

## Was the Mac Studio worth it?

I am still super pumped that I can run these experiments locally. The baby data stays on my machine, and trying a small weight update is now something I can actually do.

But **buying more memory did not buy better predictions**. This fine-tuning attempt made the probabilities a little less wrong while failing to improve the ranking that first got me interested.

The next experiment I am thinking we change gears a bit and redefine the problem. Stay tuned!

<!-- Results provenance: notebooks 06_tabicl_comparison.ipynb and 07_tabicl_finetuning.ipynb in dbt-baby-data/ml/notebooks. Notebook outputs are cleared; values were read/recomputed from saved predictions, not inferred from unexecuted cells. Snapshot: ml_sleep_training_set_20261127T091149772545.parquet. Fine-tuning run: 20261127T211557957962 (latest completed run, matching notebook 07 selection). metrics.csv, bootstrap.csv and per-label JSON/parquet files supply the paired results; notebook 06 full-context scores come from TabICLModel cache_only=True on the same snapshot. Imogen metrics recomputed from the same saved predictions. Checkpoint: tabicl-classifier-v2-20260212.ckpt, Hub revision 4dcd344ece2c00be9e831fdd35bed57b5ad83e19. -->
