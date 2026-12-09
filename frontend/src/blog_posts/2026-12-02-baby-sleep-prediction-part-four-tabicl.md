---
title: "Part 4: I bought a Mac Studio and fine-tuned a baby model. Did it help to predict my babies sleep?"
slug: "baby-sleep-prediction-tabicl"
date: 2026-12-02
category: AI
excerpt: "I compared raw TabICL to a fine tuned TabICL. TLDR: interestingly, fine tuning didn't really make a big difference."
published: true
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

This raised a question for us: **what kind of “meaning” survives that compression?** Stock price, churn, and whether my bub is going to have a nap soon represent very different things. TabICL’s approach assumes that useful statistical patterns can transfer across domains. Its vectors capture information useful for prediction, but that doesn’t necessarily imply understanding what the columns represent. It's very bizarre to me that this can work.

We also realised that **column order can affect predictions**, even when training and test columns are reordered consistently. TabICL uses positional information to distinguish columns with similar distributions. Averaging predictions across shuffled column orders reduces this sensitivity, but does not guarantee complete invariance.

The paper reports accuracy comparable to TabPFNv2 overall and speeds up to ten times faster, with promising results on larger datasets. The takeaway is that learned representations can make tabular prediction more reusable and efficient, while leaving open questions about what they preserve, what they discard, and how well they transfer to nap times.

Also another thought, I wonder how you can have a clear idea of why the model predicted something? As in model explainability? Seems like it might be tricky.

Source: [_TabICL: A Tabular Foundation Model for In-Context Learning on Large Data_](https://arxiv.org/pdf/2502.05564).

That is the original paper. The experiments below use the newer v2 classifier checkpoint. The [official repository distinguishes the versions](https://github.com/soda-inria/tabicl).

## First, give it some baby data

In [part one](/blog/predicting-baby-sleep-with-tree-models), I trained tree models to predict whether my baby would **start a sleep within the next 30 or 60 minutes**. Then came [Jev](/blog/baby-sleep-prediction-jev) and [Kumo Tabular](/blog/baby-sleep-prediction-kumo). Kumo got interesting results, but my lightweight laptop was having a very bad time.

TabICL is the next experiment. We started with frozen pretrained weights: give it labelled historical rows, then ask for probabilities on later rows. Calling `fit` supplies the context and fits preprocessing; it doesn't update the neural weights. There is still learning from my examples happening at prediction time, even though there is no gradient-based training on them.

The snapshot used here has **23,188 training rows and 4,997 validation rows**, with a separate test split.

Here are the cached full-context TabICL results from notebook 06 on those validation rows. We used one ensemble member, so this is a modest configuration rather than an exhaustive search for TabICL's best score.

| Sleep starts within | PR-AUC ↑ | ROC-AUC ↑ | Brier score ↓ | Mean predicted probability | Actual positive rate |
| ------------------- | -------: | --------: | ------------: | -------------------------: | -------------------: |
| 30 minutes          |   0.5611 |    0.8517 |        0.2116 |                     45.86% |               19.47% |
| 60 minutes          |   0.7922 |    0.8672 |        0.2536 |                     66.62% |               38.26% |

<!-- PR-AUC here means **average precision**: how well the scores rank the positive examples. ROC-AUC is another ranking measure. Brier score measures squared probability error, so lower is better. -->

The ranking is not bad (ROC), but those probabilities are very optimistic about how much sleeping is about to happen. At 30 minutes, the average prediction is nearly 46%, while the observed rate is about 19%. At 60 minutes, it is about 67% against 38%. The model has high hopes for my baby lol.

<!-- For perspective, always predicting the observed validation prevalence would give Brier scores of **0.1568** and **0.2362**. That is a descriptive reference using the evaluation labels, not a deployable forecast. Still, TabICL's full-context Brier scores are worse than both references. Ranking likely naps and giving trustworthy probabilities are clearly different jobs. -->

For comparison, rerunning notebook 06's tree baselines on this same snapshot and validation split gives:

| Model                | 30-minute PR-AUC ↑ | 30-minute Brier ↓ | 60-minute PR-AUC ↑ | 60-minute Brier ↓ |
| -------------------- | -----------------: | ----------------: | -----------------: | ----------------: |
| TabICL, full context |             0.5611 |            0.2116 |             0.7922 |            0.2536 |
| LightGBM             |             0.5561 |            0.1313 |             0.7857 |            0.1663 |
| XGBoost              |             0.5309 |            0.1411 |             0.7602 |            0.1786 |
| Random forest        |             0.5242 |            0.1303 |             0.7726 |            0.1628 |

TabICL actually has the highest average precision in this comparison, narrowly ahead of LightGBM. But like, barely. All three tree models have substantially lower probability error.

## Enter my fancy new computer

I never thought I would be a Mac person, but I bought a **Mac Studio with 64 GB of unified memory**. My husband really wanted it to mess around with local AI and I just have gotten used to Macs through work and find it hard to not use a Mac for development now.

After the Kumo experience where I was waiting 5 mins per prediction, it was shocking that the fine-tuning ran super quickly. But the several thousand dollar question: did the fine tuned model smoke the rest?

Not really, actually.

## What we fine-tuned

Notebook 07 runs a deliberately small experiment. We freeze the column and row modules and update only the final **in-context prediction stage**. That means we aren't retraining the entire network or changing the row encoder discussed above.

Each sleep horizon gets eight training episodes. An episode uses 256 labelled context rows and 128 query rows from different baby-days. AdamW updates the prediction stage with a learning rate of `1e-5`.

Checkpoint selection uses log loss on 256 sampled rows from later days _inside the training split_. The code includes whole-day gaps around the relevant boundaries. It can keep the original weights if no update helps. For this run, it selected **step 2 for 30 minutes** and **step 6 for 60 minutes**.

For the actual before-and-after comparison, both models receive the **same 768 labelled context rows** and predict the **same 4,997 validation rows**. This is the comparison that isolates the effect of updating the weights.

It is not directly interchangeable with the full-context experiment above. Notebook 06 supplies all training rows; notebook 07 uses a smaller context and different preprocessing/ensemble settings. Comparing their scores cannot tell us the effect of fine-tuning alone.

## The results: a little less wrong, not better at finding naps

| Sleep starts within | Model, with 768 context rows | PR-AUC ↑ | ROC-AUC ↑ | Brier score ↓ |
| ------------------- | ---------------------------- | -------: | --------: | ------------: |
| 30 minutes          | Frozen pretrained weights    |   0.4673 |    0.8261 |        0.1317 |
| 30 minutes          | Fine-tuned prediction stage  |   0.4664 |    0.8259 |        0.1311 |
| 60 minutes          | Frozen pretrained weights    |   0.7411 |    0.8472 |        0.1630 |
| 60 minutes          | Fine-tuned prediction stage  |   0.7351 |    0.8460 |        0.1602 |

Running the same sample for our fine tuned model vs our frozen pretrained model, the numbers are a tiny bit worse for the fine tuned model...

The full-context pretrained model ranks better than either small-context version, but also has much worse probability error.

## Is this the same as tuning a tree model?

This surprised me. I think I had mentally filed “fine-tuning” alongside “hyperparameter fine tuning XGBoost”. But they apparently change different things.

With **tree-model hyperparameter tuning**, I choose settings such as depth, learning rate and number of trees, train candidate models, and compare them on validation data. The fitted trees learn their splits and leaf values during training. The hyperparameter search chooses how that training happens.

With **neural fine-tuning**, I start with pretrained weights and change some of those weights using my own examples. That process also has hyperparameters: learning rate, number of updates, which layers to freeze, and how to sample training episodes. We chose one small recipe here; we didn't exhaustively tune that recipe.

And with **in-context learning**, the weights stay frozen while the labelled examples help establish the prediction task. TabICL was already using my baby data without any fine tuning.

So yes, my tree-model intuition of tuning => better was not the case.

<!-- There is another detail here: **we selected checkpoints using log loss, while I was hoping to see a jump in average precision**. Those objectives aren't interchangeable. A model can improve probability estimates without improving their ranking. The small Brier gains alongside flat or worse average precision are consistent with that distinction, although this experiment doesn't isolate the reason. -->

Maybe a different learning rate, more episodes, a different context, or updating more of the network would help. Maybe the pretrained model is already getting most of the useful signal available in this setup. I want to try something else so I can't be bothered to dive deeper at the moment.

## Was the Mac Studio worth it?

I am still super pumped that I can run these experiments locally. The baby data stays on my machine, and trying a small weight update is now something I can actually do.

But **buying my cool new computer did not buy better predictions**. This fine-tuning attempt made me understand a lot more about this type of model at least. And that's always the main thing isn't it?

The next experiment I am thinking we change gears a bit and redefine the problem. Stay tuned!

<!-- Results provenance: notebooks 06_tabicl_comparison.ipynb and 07_tabicl_finetuning.ipynb in dbt-baby-data/ml/notebooks. Notebook outputs are cleared; values were read/recomputed from saved predictions, not inferred from unexecuted cells. Snapshot: ml_sleep_training_set_20261127T091149772545.parquet. Fine-tuning run: 20261127T211557957962 (latest completed run, matching notebook 07 selection). metrics.csv, bootstrap.csv and per-label JSON/parquet files supply the paired results; notebook 06 full-context scores come from TabICLModel cache_only=True on the same snapshot. Imogen metrics recomputed from the same saved predictions. Checkpoint: tabicl-classifier-v2-20260212.ckpt, Hub revision 4dcd344ece2c00be9e831fdd35bed57b5ad83e19. -->
