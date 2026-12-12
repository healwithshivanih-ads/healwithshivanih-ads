# 8. Non-drug treatments for high blood pressure: honest effect sizes

Source: according to PubMed (abstracts and records), searched 12-13 Dec 2026. DOIs are links.

**How to read this file**
- Figures are systolic/diastolic change in mmHg against control, with 95% CI where the abstract gave it. "NS" = not statistically significant.
- **Read level: abstract only**, except two papers read in full: Deshmukh 2025 (Ayurveda meta-analysis) and Brunstrom 2021 (Hygia critique).
- These are trials, so an effect is cause, not association, unless marked "association". A pooled effect with I2 above 90% is a weak guide to what one person will get.
- "How common among people labelled essential" does not apply to a treatment. It is answered only for items that can RAISE BP (section 2), and there the honest answer is "unknown".
- Cheapest useful check for every item: a validated upper-arm home monitor, twice morning and evening for 7 days before starting and again at 4 to 8 weeks, changing one thing at a time. One reading cannot detect a 3 mmHg effect.
- Coach scope: foods, relaxation and weight are coach-level. Any herb or pill in a person on BP medicine, an anticoagulant or levothyroxine goes past the doctor or pharmacist first. Coach never changes a medicine, its dose or its timing.

## 1. Ranking by honest effect

| Tier | Item | What to expect in someone with raised BP |
|---|---|---|
| A. Best supported | DASH-type eating | -5.2/-2.6 pooled. Low-sodium DASH -11.5 systolic in hypertensives (but against a high-sodium control diet) |
| A | Potassium salt substitute, rural India (other agents cover this) | -4.6/-1.1 in 502 Indian hypertensives |
| A | Vegetarian diet against an omnivorous diet | -4.8/-2.2 |
| A | Weight loss | Lowers BP; Cochrane says the size is uncertain |
| B. Likely real, size uncertain | Milled flaxseed 30 g/day | About -3 pooled; -10 to -15 in one strong trial |
| B | Garlic | -5 overall, -9 in hypertensives; small trials |
| B | Hibiscus | -7 against placebo; I2 95% |
| B | Psyllium, pulses, cocoa | -2 to -3 systolic each |
| B | Magnesium | -2.8/-2.1; larger if on BP medicine or low in magnesium |
| B | Omega-3 2 to 3 g/day EPA+DHA | -2.6/-1.6 |
| B | Yoga | -8/-5 against waiting list; only -4 (NS) against an active control |
| C. Small or thin | Taurine, vitamin C, sesame, pomegranate, nigella, tea, vinegar, quercetin, nattokinase, arginine, music, TM, stair climbing | -2 to -6 in small, short or mixed trials |
| D. Single unreplicated trial | Celery seed, arjuna, jatamansi, acetylated-butyrylated starch | Look large; treat as unproven |
| E. No useful effect shown | See "does not hold up" below | |
| F. Can RAISE BP | Vitamin C plus grape seed polyphenols; vitamin E in type 2 diabetes; melatonin with nifedipine | +5 to +7 systolic |

## 2. Things that can raise BP or blunt treatment (most useful part of this file)

**2.1 Vitamin C 500 mg plus grape seed polyphenols 1,000 mg, taken together, raised BP.**
69 treated hypertensives, double-blind factorial RCT, 6 weeks, 24-h monitoring, 2005 | combination +4.8 (SE 0.9)/+2.7 (SE 0.6) against placebo, P<0.0001; vitamin C alone -1.8; polyphenols alone -1.3 NS | [10.1097/00004872-200502000-00026](https://doi.org/10.1097/00004872-200502000-00026) (PMID 15662232). The combination also raised BP variability: [10.1017/S0007114514002542](https://doi.org/10.1017/S0007114514002542) (PMID 25234339) | Strength: single-study, strong design, not replicated | Cause: yes within the trial | How common: unknown | Clue: an "antioxidant" or skin product listing both, BP drifting up since it began | Check: read the label; home BP for 2 weeks off it | Coach can act (stop a supplement) | Catalogue: NEW. `supplements/vitamin-c.yaml` and `supplements/grapeseed-extract.yaml` do not mention each other.

**2.2 Vitamin E 500 mg/day raised BP in type 2 diabetes.**
58 people, double-blind RCT, 6 weeks, 2007 | alpha-tocopherol +7.0 (5.2, 8.8)/+5.3 (4.0, 6.5); mixed tocopherols +6.8 (4.9, 8.6)/+3.6 (2.3, 4.9), pulse +2 | [10.1097/01.hjh.0000254373.96111.43](https://doi.org/10.1097/01.hjh.0000254373.96111.43) (PMID 17143195) | single-study, strong design | cause: yes | how common: unknown | clue: diabetic on high-dose vitamin E | coach can act | Already in `supplements/vitamin-e.yaml`; `claims/vitamin-e-lowers-cv-events-hp-2-2-diabetics.yaml` should point to it.

**2.3 Melatonin 5 mg at night raised 24-h BP in people controlled on nifedipine.**
47 hypertensives, double-blind crossover, 4 weeks each, 24-h monitoring, 2000 | +6.5/+4.9, pulse +3.9 | [10.1046/j.1365-2125.2000.00195.x](https://doi.org/10.1046/j.1365-2125.2000.00195.x) (PMID 10792199) | single-study; tested nifedipine only, so whether amlodipine behaves the same is not known | cause: yes | clue: on a calcium-channel blocker, control slipped after a sleep aid started | check: home BP on and off, with the doctor told | doctor decides | Catalogue: `supplements/melatonin.yaml` now carries this warning. It was absent earlier in this work and appeared as an uncommitted edit that I did not make.

**2.4 Green tea cuts the beta-blocker nadolol sharply.**
Healthy volunteers, crossover | [10.1038/clpt.2013.241](https://doi.org/10.1038/clpt.2013.241) (PMID 24419562); exposure about halved even when tea was taken an hour before (ratio about 0.54) [10.1111/bcp.14315](https://doi.org/10.1111/bcp.14315) (PMID 32320490) | moderate, drug-specific; do not extend it to all beta-blockers | Already in `supplements/green-tea.yaml`.

**2.5 Fruit juice and beta-blockers or calcium-channel blockers.** Orange and apple juice reduce atenolol absorption; grapefruit raises felodipine | [10.1111/j.1365-2125.2010.03722.x](https://doi.org/10.1111/j.1365-2125.2010.03722.x) (PMID 21039758), [10.4088/JCP.14f09572](https://doi.org/10.4088/JCP.14f09572) (PMID 25470100), [10.2165/00129784-200404050-00002](https://doi.org/10.2165/00129784-200404050-00002) (PMID 15449971) | moderate | clue: tablets taken with juice | coach can suggest plain water and asking the pharmacist.

**2.6 Cold rooms raise morning BP.** [10.1161/HYPERTENSIONAHA.125.26518](https://doi.org/10.1161/HYPERTENSIONAHA.125.26518) (PMID 41778326); Japanese seasonal guidance [10.1038/s41440-026-02826-y](https://doi.org/10.1038/s41440-026-02826-y) (PMID 42855532) | mostly association | clue: readings higher every winter (north India, hill towns) | check: note room temperature beside the reading | coach can act; medicine changes are the doctor's | NEW.

## 3. Foods, drinks and spices

| Item | Evidence | Effect mmHg | Links | Strength | Practical / risk | Catalogue |
|---|---|---|---|---|---|---|
| Flaxseed, milled | FlaxPAD: 110 people with leg-artery disease, 30 g/day, 6 months, double-blind, 2013 | about -10/-7; if SBP 140 or more, -15/-7 | [10.1161/HYPERTENSIONAHA.113.02094](https://doi.org/10.1161/HYPERTENSIONAHA.113.02094) (PMID 24126178) | single strong trial, special population | Build up slowly with water | `flax-seed.yaml` says "modest BP" but gives no trial or dose: NEW detail |
| Flaxseed, pooled | 33 trials, n=2,427, 2023 | -3.19 (-4.15, -2.24)/-2.61; I2 92%; larger at 30 g, over 20 weeks | [10.1039/d2fo02566c](https://doi.org/10.1039/d2fo02566c) (PMID 36622248) | moderate | Usual 1-2 tbsp is below the tested dose | NEW |
| Flaxseed, hypertensives | 5 RCTs, 2024 | -8.64 (-15.41, -1.87)/-4.87 (-8.37, -1.37) | [10.7762/cnr.2024.13.4.295](https://doi.org/10.7762/cnr.2024.13.4.295) (PMID 39526211) | weak to moderate (leans on FlaxPAD) | | NEW |
| Garlic | 20 trials, n=970, 2016 | -5.1 (SE 2.2)/-2.5; hypertensives -8.7/-6.1 | [10.3945/jn.114.202192](https://doi.org/10.3945/jn.114.202192) (PMID 26764326) | moderate | Bleeding caution with anticoagulants | Present, overstated |
| Aged garlic | 79 uncontrolled on medicine, 12 weeks | 480 mg: -11.8 (SE 5.4); 240 mg nil; 960 mg -7.4 borderline (P=0.07); DBP NS in every arm | [10.1038/ejcn.2012.178](https://doi.org/10.1038/ejcn.2012.178) (PMID 23169470) | weak: no clean dose response | | Present |
| Hibiscus (ambadi/gongura calyx) | Meta 2022 | -7.10 (-13.00, -1.20); I2 95% | [10.1093/nutrit/nuab104](https://doi.org/10.1093/nutrit/nuab104) (PMID 34927694); also -6.67/-4.35, NS in metabolic syndrome [10.1097/FJC.0000000000001161](https://doi.org/10.1097/FJC.0000000000001161) (PMID 34694241) | weak to moderate | Earlier review: weaker than ACE inhibitors [10.1016/j.phymed.2009.09.002](https://doi.org/10.1016/j.phymed.2009.09.002) (PMID 19801187) | Present, overstated |
| Cocoa flavanols | 25 RCTs, n=1,167, 2026 | -2.73 (-3.45, -2.02)/-1.85 (-2.73, -0.97) | [10.1016/j.jnha.2026.100966](https://doi.org/10.1016/j.jnha.2026.100966) (PMID 42679502) | moderate for small drop | See COSMOS below | NEW |
| Cocoa, prevention | COSMOS: 8,905 without hypertension, 3.4 y | HR for new hypertension 0.96 (0.88-1.05), null; subgroup SBP under 120 HR 0.76 | [10.1161/HYPERTENSIONAHA.125.25209](https://doi.org/10.1161/HYPERTENSIONAHA.125.25209) (PMID 40832703) | strong null | Sweet chocolate is not the test product | NEW |
| Sesame | Meta 2017 | All -7.83/-5.83 (I2 99%); high-quality trials only -3.23 (-5.67, -0.79)/-2.08 NS | [10.1002/jsfa.8361](https://doi.org/10.1002/jsfa.8361) (PMID 28387047); sesamin -3.66 (-6.22, -1.11) [10.3389/fendo.2022.842152](https://doi.org/10.3389/fendo.2022.842152) (PMID 35311241) | weak to moderate | Teaches how quality shrinks effects | NEW |
| Sesame oil, India | Open-label, 300 hypertensives + 100 normotensives, sesame/rice-bran blend, 60 days, 2016; 530 on nifedipine, 2005 | Fell from baseline; no placebo; mmHg not in abstracts. All arms, including drug alone, fell in 2005 | [10.1016/j.jacl.2015.12.011](https://doi.org/10.1016/j.jacl.2015.12.011) (PMID 27055965), [10.1016/j.cccn.2004.12.009](https://doi.org/10.1016/j.cccn.2004.12.009) (PMID 15820483) | weak | An oil swap, not extra oil; additive with nifedipine | NEW |
| Pomegranate juice | Meta 2017; 2023 | -4.96 (-7.67, -2.25)/-2.01; benefit gone after 2 months | [10.1016/j.phrs.2016.11.018](https://doi.org/10.1016/j.phrs.2016.11.018) (PMID 27888156), [10.1002/ptr.7952](https://doi.org/10.1002/ptr.7952) (PMID 37461211) | weak | Sugar; case reports with warfarin [10.1136/emj.2007.055855](https://doi.org/10.1136/emj.2007.055855) (PMID 20029019), [10.1592/phco.29.8.1002](https://doi.org/10.1592/phco.29.8.1002) (PMID 19637955) | NEW |
| Celery seed extract | One Iranian crossover, 4 weeks, 24-h monitor, 2022 | 141.2 to 130.0 / 92.2 to 84.2; no change on placebo | [10.1002/ptr.7469](https://doi.org/10.1002/ptr.7469) (PMID 35624525) | single-study. The same trial is reported in companion papers, which is not replication | Seed extract, not kitchen pinch | NEW |
| Nigella (kalonji) | Metas 2016, 2023 | -3.26 (-5.10, -1.42)/-2.80; -3.06/-2.69 | [10.1097/HJH.0000000000001049](https://doi.org/10.1097/HJH.0000000000001049) (PMID 27512971), [10.1002/ptr.7891](https://doi.org/10.1002/ptr.7891) (PMID 37341696) | weak to moderate | Powder beat oil | NEW |
| Cinnamon | Metas disagree | -0.61 NS/-0.93 against -5.17/-3.36 | [10.2174/1871530320666200729143614](https://doi.org/10.2174/1871530320666200729143614) (PMID 32727334), [10.1016/j.clnesp.2020.01.002](https://doi.org/10.1016/j.clnesp.2020.01.002) (PMID 32220351) | weak | Do not sell for BP | Present as strong |
| Ginger | Metas 2019, 2026 | -6.36/-2.12 only at 3 g or more, age 50 or less, 8 weeks or less; T2D -1.62 (-3.01, -0.24) | [10.1002/ptr.6362](https://doi.org/10.1002/ptr.6362) (PMID 30972845), [10.1186/s13643-026-03251-5](https://doi.org/10.1186/s13643-026-03251-5) (PMID 42337792) | weak | Raised losartan levels in RATS | NEW |
| Turmeric/curcumin | 2019; 35 RCTs 2024 | -0.69 (-2.01, 0.64) NS; -2.02/-0.82 | [10.1016/j.phrs.2019.104505](https://doi.org/10.1016/j.phrs.2019.104505) (PMID 31647981), [10.1016/j.clnesp.2023.12.009](https://doi.org/10.1016/j.clnesp.2023.12.009) (PMID 38220376) | weak/near nil | | NEW |
| Green tea | Meta 2014; raised-BP groups 2020 | -1.98/-1.92; about -3.5/-1.0 | [10.1038/srep06251](https://doi.org/10.1038/srep06251) (PMID 25176280), [10.1016/j.ctim.2020.102430](https://doi.org/10.1016/j.ctim.2020.102430) (PMID 32507441) | moderate, small | Needs about 3 months; see 2.4 | NEW for BP |
| Black tea | 24-h RCT 2013 | -0.2 (-1.5, 1.0)/0.0, short term | [10.1039/c2fo30186e](https://doi.org/10.1039/c2fo30186e) (PMID 23038021) | moderate null, short term | Milk chai not tested | NEW |
| Olive leaf | 500 mg twice daily against captopril, 2011 | -11.5/-4.8 against -13.7/-6.4; **no placebo arm** | [10.1016/j.phymed.2010.08.016](https://doi.org/10.1016/j.phymed.2010.08.016) (PMID 21036583); review: no robust conclusion [10.7717/peerj.11173](https://doi.org/10.7717/peerj.11173) (PMID 33868820) | weak | Do not call "equal to drugs" | Present as strong |
| Fermented milk | Cochrane 2012 | No effect concluded | [10.1002/14651858.CD008118.pub2](https://doi.org/10.1002/14651858.CD008118.pub2) (PMID 22513955) | moderate null | Lactotripeptides: Asian trials -6.93/-3.98, European -1.17 NS [10.1038/jhh.2010.85](https://doi.org/10.1038/jhh.2010.85) (PMID 20811398) | NEW |
| Probiotic yoghurt | RCT 2015 (La5/Bb12) | Nil | [10.1016/j.numecd.2014.07.012](https://doi.org/10.1016/j.numecd.2014.07.012) (PMID 25171898) | single null | Eat curd as food, not BP treatment. No dahi or chaas BP trial found | NEW |
| Soy isoflavones | Metas 2012, 2010 | Hypertensives -5.94 (-10.55, -1.34)/-3.35, normotensives nil; other pooling -1.92 (-3.45, -0.39)/nil | [10.1016/j.numecd.2010.09.006](https://doi.org/10.1016/j.numecd.2010.09.006) (PMID 21310599), [10.1097/HJH.0b013e32833c6edb](https://doi.org/10.1097/HJH.0b013e32833c6edb) (PMID 20577121) | weak to moderate | Levothyroxine: see section 7 | NEW |
| Pulses | 8 isocaloric trials, n=554, 2014 | -2.25 (-4.22, -0.28)/-0.71 NS | [10.1093/ajh/hpt155](https://doi.org/10.1093/ajh/hpt155) (PMID 24014659) | moderate, small | Best fit for Indian vegetarian plates | NEW |
| Nuts | Meta 2015 | Pistachio -1.82 (-2.97, -0.67); no other single nut lowered SBP | [10.3945/ajcn.114.091595](https://doi.org/10.3945/ajcn.114.091595) (PMID 25809855) | moderate, small | Unsalted | not checked |
| Millets | Pooled, mainly a lipid review, 2021 | "4% and 5%" SBP/DBP fall, from few studies | [10.3389/fnut.2021.700778](https://doi.org/10.3389/fnut.2021.700778) (PMID 34485362) | weak. Authors infer BP benefit from lipids. No trial in hypertensives found | Fine as a grain, not as BP therapy | NEW |
| Vinegar | Meta 2022 | -3.36/-2.61 at about 30 ml/day, low certainty | [10.1016/j.ctim.2022.102887](https://doi.org/10.1016/j.ctim.2022.102887) (PMID 36152934) | weak | Dilute | NEW |
| Psyllium (isabgol) | 11 trials, n=592, 2020; 14 RCTs, n=802, 2024 | -2.04 (-2.82, -1.63); -2.24 (-3.13, -1.35)/nil | [10.3904/kjim.2019.049](https://doi.org/10.3904/kjim.2019.049) (PMID 32066221), [10.1002/fsn3.3863](https://doi.org/10.1002/fsn3.3863) (PMID 39479650) | moderate, small | Cheap. Space from medicines | NEW |
| Special fermentable starch | 20 untreated hypertensives, 40 g/day, 3-week crossover, 2023 | 24-h SBP fell (abstract says "clinically relevant"; a review gives 5-6 mmHg) | [10.1038/s44161-022-00197-4](https://doi.org/10.1038/s44161-022-00197-4) (PMID 39196205); [10.2147/IJGM.S613324](https://doi.org/10.2147/IJGM.S613324) (PMID 42266442) | single-study | Not a food she can buy. Not the same as cooled rice | NEW |
| Fenugreek | Meta 2023 | -3.46/nil | [10.1007/s40292-023-00565-6](https://doi.org/10.1007/s40292-023-00565-6) (PMID 36763260) | weak | Case report with warfarin (boldo-fenugreek) [10.1592/phco.21.5.509.34492](https://doi.org/10.1592/phco.21.5.509.34492) (PMID 11310527) | NEW |
| Cardamom | India, 20 people, 3 g/day, 12 weeks, **no control group**, 2009 | "Significant"; mmHg not in abstract | no DOI, PMID 20361714 | weak | Often quoted; proves nothing | NEW |
| Amla | India, 150 hypertensives, 500 mg twice daily on top of medicines, double-blind, 12 weeks, 2021 | **No added reduction** in SBP, DBP, stiffness, lipids | [10.1002/ptr.7043](https://doi.org/10.1002/ptr.7043) (PMID 33570228) | moderate null | Good quality Indian negative | NEW |
| Beetroot | Left to the nitrate agent | | | | | |

## 4. Eating patterns, fasting, weight

- **DASH.** 31 trials, n=4,414: -5.2 (-7.0, -3.4)/-2.6 (-3.5, -1.7) [10.3390/nu11020338](https://doi.org/10.3390/nu11020338) (PMID 30764511). DASH-Sodium: low-sodium DASH against high-sodium control, -11.5 systolic in hypertensives [10.1056/NEJM200101043440101](https://doi.org/10.1056/NEJM200101043440101) (PMID 11136953). Strong. Present (`dash-diet-lowers-systolic-11-5mmhg-in-hypertensives.yaml`): it should say the 11.5 is diet AND low salt, against a high-salt control.
- **India-adapted DASH: I found no randomised trial with a mmHg result.** This is a real gap. The nearest, DISHA, a large Indian cluster trial of lifestyle advice by frontline health workers, was null: difference 1.75 (-0.21 to 3.70) [10.1161/JAHA.121.023526](https://doi.org/10.1161/JAHA.121.023526) (PMID 35229621). A pooled set of Indian lifestyle trials gives about -4.8 (-6.17, -3.39)/-2.06 [10.7759/cureus.109457](https://doi.org/10.7759/cureus.109457) (PMID 42338876) (weak). Reading: handing out advice does little; supported change does more. Nepal education trial: -18.7 against -11.2 [10.1371/journal.pone.0258406](https://doi.org/10.1371/journal.pone.0258406) (PMID 34637478); note how far the control group fell.
- **Vegetarian diet.** 7 trials, n=311: -4.8 (-6.6, -3.1)/-2.2 (-3.5, -1.0), I2 0 [10.1001/jamainternmed.2013.14547](https://doi.org/10.1001/jamainternmed.2013.14547) (PMID 24566947). Moderate. Trials were against omnivores, so it does not promise a further fall in someone already vegetarian. Present.
- **Mediterranean diet:** Cochrane low certainty [10.1002/14651858.CD009825.pub3](https://doi.org/10.1002/14651858.CD009825.pub3) (PMID 30864165).
- **Time-restricted eating/fasting:** about the same as ordinary calorie restriction [10.1136/bmj-2024-082007](https://doi.org/10.1136/bmj-2024-082007) (PMID 40533200). Early eating window: DBP -4 (-8, 0) in one trial [10.1001/jamainternmed.2022.3050](https://doi.org/10.1001/jamainternmed.2022.3050) (PMID 35939311); early beats late [10.1136/bmjmed-2024-001071](https://doi.org/10.1136/bmjmed-2024-001071) (PMID 41586347).
- **Late salty dinner** slowed overnight sodium clearance in young early hypertensives, pilot [10.1152/japplphysiol.00443.2025](https://doi.org/10.1152/japplphysiol.00443.2025) (PMID 41379631). Single-study, weak, but low-risk advice: the saltiest meal should not be the late one. Coach can act. NEW.
- **Prolonged water fasting:** -37/-13 [10.1067/mmt.2001.115263](https://doi.org/10.1067/mmt.2001.115263) (PMID 11416824) and -20/-7 [10.1089/107555302320825165](https://doi.org/10.1089/107555302320825165) (PMID 12470446), both uncontrolled. Buchinger, n=1,610 in an observational series; medicines were stopped in 23.6% and cut in 43.5% of medicated patients under medical care [10.1161/JAHA.120.018649](https://doi.org/10.1161/JAHA.120.018649) (PMID 33222606). Gains gone 3-4 months after refeeding [10.1093/nutrit/nuad081](https://doi.org/10.1093/nutrit/nuad081) (PMID 37377031). **Doctor only.** Fasting on a diuretic, ACE inhibitor or ARB risks low BP and kidney injury (unsourced here).
- **Weight loss:** Cochrane 2021 lowers BP, size uncertain, no outcome data [10.1002/14651858.CD008274.pub4](https://doi.org/10.1002/14651858.CD008274.pub4) (PMID 33555049).

## 5. Ayurvedic and Indian herbs

| Herb | Evidence | Effect mmHg | Links | Strength and comment |
|---|---|---|---|---|
| Ayurvedic formulas overall | 10 RCTs, n=524, 2025, **full text** | Against placebo -2.63 (-6.04, 0.79)/-2.67 NS | [10.3389/fphar.2025.1695614](https://doi.org/10.3389/fphar.2025.1695614) (PMID 41487502) | Weak/null. I2 over 90%; no trial reported allocation concealment; 9 of 10 had risk-of-bias concerns. The "-0.22 against drugs" looks like a standardised difference labelled as mmHg (my reading). Do not quote it as "equal to medicines" |
| Arjuna bark | India, triple-blind, 44 people all on telmisartan 40 mg, 3 g/day, 28 days, 2026 | Greater fall than placebo, P<0.001; mmHg not in abstract | [10.1016/j.explore.2026.103535](https://doi.org/10.1016/j.explore.2026.103535) (PMID 42753288) | Single-study, tiny, short. Adds to an ARB, so doctor informed. Only `home_remedies/arjuna-heart-tonic.yaml` exists: NEW evidence |
| Jatamansi | Bangalore, single-blind, n=40, 3 g/day, 4 weeks, 2020 | 144.2 to 134.3 / 94.9 to 83.1; placebo unchanged | [10.1016/j.ctim.2020.102532](https://doi.org/10.1016/j.ctim.2020.102532) (PMID 33066862) | Single-study. Odd pattern: diastolic fell more than systolic and the placebo arm did not move. Needs independent repeat |
| Sarpagandha/Rauwolfia (contains reserpine, a real drug) | Cochrane, 4 RCTs, n=237 | Reserpine -7.92 (-14.05, -1.78) | [10.1002/14651858.CD007655.pub3](https://doi.org/10.1002/14651858.CD007655.pub3) (PMID 27997978); 1949 Indian trial record [10.1136/hrt.11.4.350](https://doi.org/10.1136/hrt.11.4.350) (PMID 18140347) (no abstract, not read) | Moderate that it works. **Doctor only.** Depression concern dates from the 1950s (title only read: [10.1001/jama.1955.02960330013004](https://doi.org/10.1001/jama.1955.02960330013004) (PMID 13271103)); I could not source a modern risk estimate. Stacks with BP medicines. `rauwolfia-serpentina.yaml` already cautions well. An Indian trial against amlodipine, n=150, has only a protocol [10.1186/s12906-025-04802-4](https://doi.org/10.1186/s12906-025-04802-4) (PMID 40025470) |
| Ashwagandha | RCT, stressed hypertensives, 2026 | Anxiety and cortisol better; BP only "favourable trends" | [10.1080/10253890.2026.2669544](https://doi.org/10.1080/10253890.2026.2669544) (PMID 42105298) | No BP claim justified. Thyroid: section 7 |
| Tulsi | No BP trial in hypertensives found | | | No evidence |
| Moringa | RCTs null | No difference | [10.1177/02601060231176873](https://doi.org/10.1177/02601060231176873) (PMID 37229639), [10.3390/nu14091937](https://doi.org/10.3390/nu14091937) (PMID 35565903); "premature" [10.3390/nu17071258](https://doi.org/10.3390/nu17071258) (PMID 40219017) | Null |
| Brahmi (Bacopa) | RCT 2008 | No BP effect | [10.1089/acm.2008.0018](https://doi.org/10.1089/acm.2008.0018) (PMID 18611150) | Null; the positive data are in rats |
| Punarnava, Pueraria, guggul | Inside the 2025 review | Punarnava 14/8 against hydrochlorothiazide 21/10; Pueraria -25/-11 in n=30 | same review | Weak; the Pueraria figure is implausibly large |

## 6. Supplements

| Supplement | Effect mmHg | Links | Strength and comment | Catalogue |
|---|---|---|---|---|
| CoQ10 | Cochrane 2016: 2 usable RCTs, n=50, -3.68 (-8.86, 1.49)/-2.03 NS. Broader cardiometabolic meta, 26 trials: -4.77 (-6.57, -2.97), best at 100-200 mg, U-shaped | [10.1002/14651858.CD007435.pub3](https://doi.org/10.1002/14651858.CD007435.pub3) (PMID 26935713), [10.1093/advances/nmac100](https://doi.org/10.1093/advances/nmac100) (PMID 36130103) | Conflicting. The old -11/-7 rested on trials Cochrane called unreliable [10.1002/14651858.CD007435.pub2](https://doi.org/10.1002/14651858.CD007435.pub2) (PMID 19821418). A 10-17 drop is not supported | Contradicts 2 entries |
| Magnesium | 38 RCTs, n=2,709, median 365 mg: -2.81 (-4.32, -1.29)/-2.05 (-3.23, -0.88). Hypertensives on medicine -7.68/-2.96; low magnesium -5.97/-4.75; normotensives NS. **No dose response (P 0.20 or more)** | [10.1161/HYPERTENSIONAHA.125.25129](https://doi.org/10.1161/HYPERTENSIONAHA.125.25129) (PMID 41000008) | Moderate; high heterogeneity; subgroups are suggestive only | Contradicts dose claim |
| Omega-3 | 2 g/day -2.61 (-3.57, -1.65)/-1.64; best 2-3 g | [10.1161/JAHA.121.025071](https://doi.org/10.1161/JAHA.121.025071) (PMID 35647665); Cochrane: little or none [10.1002/14651858.CD003177.pub5](https://doi.org/10.1002/14651858.CD003177.pub5) (PMID 32114706) | Moderate, small | Overstated |
| Taurine 1.6 g | 120 prehypertensives, 12 weeks: clinic -7.2/-4.7 against placebo -2.6/-1.3; 24-h -3.8/-3.5 against -0.3/-0.6 | [10.1161/HYPERTENSIONAHA.115.06624](https://doi.org/10.1161/HYPERTENSIONAHA.115.06624) (PMID 26781281); metas about -3/-3 [10.1007/s11906-018-0881-z](https://doi.org/10.1007/s11906-018-0881-z) (PMID 30006901), -4.67/-2.90 [10.1016/j.ejphar.2020.173533](https://doi.org/10.1016/j.ejphar.2020.173533) (PMID 32871172) | Moderate-weak; good single RCT. Vegetarians eat little taurine (unsourced) | NEW claim |
| Vitamin C about 500 mg | -3.84 (-5.29, -2.38)/-1.48; hypertensives -4.85/-1.67 NS | [10.3945/ajcn.111.027995](https://doi.org/10.3945/ajcn.111.027995) (PMID 22492364) | Moderate, short trials. See 2.1 | Present; dose in Murray entry (up to 3 g/day) is untested here |
| Vitamin D | DAYLIGHT, deficient adults: null. Umbrella -0.69/-0.66 | [10.1161/CIRCULATIONAHA.114.011732](https://doi.org/10.1161/CIRCULATIONAHA.114.011732) (PMID 25359163), [10.1016/j.clinthera.2023.07.020](https://doi.org/10.1016/j.clinthera.2023.07.020) (PMID 37612170) | Strong null. Treat deficiency for bone, not BP | NEW |
| Probiotics | DBP about -1.3 | [10.1016/j.numecd.2022.09.005](https://doi.org/10.1016/j.numecd.2022.09.005) (PMID 36599781) | Weak, trivial | NEW |
| Melatonin | Slow-release night SBP -6.1 (-10.7, -1.5)/-3.5; fast-release nil. Newer: -3.57 (-7.88, 0.73) NS | [10.2147/VHRM.S24603](https://doi.org/10.2147/VHRM.S24603) (PMID 21966222), [10.1111/jch.14482](https://doi.org/10.1111/jch.14482) (PMID 35388609) | Weak; see 2.3 | NEW |
| GABA | Small fall with GABA-chlorella; GABA bread null on 24-h | [10.1080/10641960902977908](https://doi.org/10.1080/10641960902977908) (PMID 19811362), [10.1097/MD.0000000000001807](https://doi.org/10.1097/MD.0000000000001807) (PMID 26579797) | Weak | |
| Theanine | Found BP data in rats only | [10.1271/bbb.59.615](https://doi.org/10.1271/bbb.59.615) (PMID 7539642) | Animal-only | |
| Grape seed | -3.55 (-7.59, 0.49) NS | [10.1016/j.phrs.2021.105905](https://doi.org/10.1016/j.phrs.2021.105905) (PMID 34798267) | Weak; see 2.1 | Present |
| Pycnogenol | Double-blind trials only: -0.03, null; looser pooling -3.22/-1.91 | [10.1177/0003319719889428](https://doi.org/10.1177/0003319719889428) (PMID 31763928), [10.1002/ptr.6515](https://doi.org/10.1002/ptr.6515) (PMID 31637782) | Does not hold up | NEW |
| Nattokinase | 73 completers, 8 weeks: -5.55 (-10.5, -0.57)/-2.84; 3-year NAPS in low-risk people: no BP effect | [10.1291/hypres.31.1583](https://doi.org/10.1291/hypres.31.1583) (PMID 18971533), [10.3233/CH-211147](https://doi.org/10.3233/CH-211147) (PMID 33843667) | Weak. Not with anticoagulants | Present in supplement file |
| L-arginine | -5.39 (-8.54, -2.25)/-2.66 at 4-24 g | [10.1016/j.ahj.2011.09.012](https://doi.org/10.1016/j.ahj.2011.09.012) (PMID 22137067) | Moderate-weak. **Never after a heart attack:** 6 deaths against 0 [10.1001/jama.295.1.58](https://doi.org/10.1001/jama.295.1.58) (PMID 16391217) | Present, warning present |
| Potassium citrate | Similar to potassium chloride | [10.1161/01.HYP.0000158264.36590.19](https://doi.org/10.1161/01.HYP.0000158264.36590.19) (PMID 15723964) | Weak; small null trial PMID 1921255. Doctor only with ACE inhibitor, ARB, spironolactone or kidney disease | |
| Quercetin | Only at 500 mg or more; -3.09/-2.86 | [10.1161/JAHA.115.002713](https://doi.org/10.1161/JAHA.115.002713) (PMID 27405810), [10.1093/nutrit/nuz071](https://doi.org/10.1093/nutrit/nuz071) (PMID 31940027) | Weak to moderate | NEW |

## 7. Mind-body, heat, cold, touch and movement breaks

- **Yoga.** 30 RCTs, n=2,283: -7.95 (-10.24, -5.66)/-4.93 against waiting list; against an active control -4.16 (-10.76, 2.44) NS/-1.88 (-3.41, -0.36). Very low certainty [10.1371/journal.pone.0323268](https://doi.org/10.1371/journal.pone.0323268) (PMID 40367243). One 3-arm trial found only yoga **without postures** (breathing and meditation) lowered 24-h systolic [10.3238/arztebl.2018.0833](https://doi.org/10.3238/arztebl.2018.0833) (PMID 30722837). Weak. NEW.
- **Pranayama** (for ranking only). Sheetali, India, n=100, 3 months, lower BP, unblinded, mmHg not in abstract [10.1016/j.ctcp.2020.101138](https://doi.org/10.1016/j.ctcp.2020.101138) (PMID 32379673). One session of Bhramari did **not** lower BP in an Indian RCT [10.1016/j.explore.2020.03.009](https://doi.org/10.1016/j.explore.2020.03.009) (PMID 32620379). Kapalbhati shifts the nervous system towards alertness, the wrong direction [10.4103/jfmpc.jfmpc_1662_21](https://doi.org/10.4103/jfmpc.jfmpc_1662_21) (PMID 35360798); no BP harm trial found.
- **Patel, 1975 Lancet:** yoga relaxation with biofeedback, n=34, 168/100 to 141/84 against 169/101 to 160/96 [10.1016/s0140-6736(75)90002-1](https://doi.org/10.1016/s0140-6736%2875%2990002-1) (PMID 49737). Historic, tiny, never matched since.
- **Transcendental Meditation:** -3.3/-1.8, fades after 3 months [10.1097/JCN.0000000000000849](https://doi.org/10.1097/JCN.0000000000000849) (PMID 35412731). Stress programmes overall: short-term only, very low certainty [10.1136/bmjmed-2024-001098](https://doi.org/10.1136/bmjmed-2024-001098) (PMID 40519356). Mindfulness: clinic BP lower but 24-h BP not better than muscle relaxation [10.1097/PSY.0b013e3182a3e4e5](https://doi.org/10.1097/PSY.0b013e3182a3e4e5) (PMID 24127622).
- **Music:** 3 trials, SBP -6.58 [10.1016/j.ijcard.2016.03.197](https://doi.org/10.1016/j.ijcard.2016.03.197) (PMID 27096963). Raga Bhimpalas, India, n=100, 3 months: 24-h diastolic 85.1 to 83 [10.1016/j.ctcp.2015.05.004](https://doi.org/10.1016/j.ctcp.2015.05.004) (PMID 26007202). Weak, harmless.
- **Sauna.** Finnish men, 4-7 a week against 1: HR 0.53 (0.28-0.98) for new hypertension [10.1093/ajh/hpx102](https://doi.org/10.1093/ajh/hpx102) (PMID 28633297): association. **Trial of 8 weeks of home leg heating in hypertensive postmenopausal women: no lasting drop** [10.1152/japplphysiol.90170.2026](https://doi.org/10.1152/japplphysiol.90170.2026) (PMID 42804377). Hot arm bath: diastolic lower for 15 minutes [10.1016/j.ctim.2025.103257](https://doi.org/10.1016/j.ctim.2025.103257) (PMID 41093019). Larger drops reported in beta-blocker users [10.1016/j.ctim.2026.103341](https://doi.org/10.1016/j.ctim.2026.103341) (PMID 41794190); fainting caution on any BP medicine.
- **Forest walking:** lower during and just after [10.1186/s12906-017-1912-z](https://doi.org/10.1186/s12906-017-1912-z) (PMID 28814305); no lasting evidence. **Cold plunges:** no trial supporting them for BP found; cold raises BP (2.6).
- **Grounding:** 10 cases, no control, PMID 30982019. No evidence.
- **Acupuncture:** no better than sham in SHARP, n=192, systolic difference CI -4.0 to 4.6 [10.1161/01.HYP.0000241090.28070.4c](https://doi.org/10.1161/01.HYP.0000241090.28070.4c) (PMID 17015784); Cochrane: no sustained effect [10.1002/14651858.CD008821.pub2](https://doi.org/10.1002/14651858.CD008821.pub2) (PMID 30480757).
- **Massage:** -7.39/-5.04, low-quality trials [10.1097/JCN.0000000000000217](https://doi.org/10.1097/JCN.0000000000000217) (PMID 25419947). Weak.
- **Stairs:** 41 postmenopausal women with stage 2 hypertension, 192 steps, 2-5 times a day, 4 days a week, 12 weeks: BP and stiffness fell (mmHg not in abstract; erratum exists) [10.1097/GME.0000000000001072](https://doi.org/10.1097/GME.0000000000001072) (PMID 29438269). Single-study. **Walking breaks** on top of exercise: -1.7 (-2.8, -0.6), women -3.2 [10.1161/HYPERTENSIONAHA.118.12373](https://doi.org/10.1161/HYPERTENSIONAHA.118.12373) (PMID 30782027). **Sit-stand desk alone:** -0.9 NS [10.1097/HJH.0000000000001463](https://doi.org/10.1097/HJH.0000000000001463) (PMID 28704258).

## 8. Timing of BP medicines

**When the tablet is taken does not change heart attacks, strokes or deaths.**
- TIME, UK, n=21,104, 5.2 years: evening against morning HR 0.95 (0.83-1.10) [10.1016/S0140-6736(22)01786-X](https://doi.org/10.1016/S0140-6736%2822%2901786-X) (PMID 36240838).
- BedMed, Canada, 2025: aHR 0.96 (0.77-1.19), bedtime safe [10.1001/jama.2025.4390](https://doi.org/10.1001/jama.2025.4390) (PMID 40354045). BedMed-Frail null [10.1001/jamanetworkopen.2025.13812](https://doi.org/10.1001/jamanetworkopen.2025.13812) (PMID 40354050).
- Meta of 5 RCTs, n=46,606: low-risk-of-bias trials HR 0.94 (0.86-1.03) [10.1016/j.cjca.2025.08.328](https://doi.org/10.1016/j.cjca.2025.08.328) (PMID 40840632).
- Still open: bedtime dosing lowers night BP more in people whose BP does not dip [10.1111/jch.70331](https://doi.org/10.1111/jch.70331) (PMID 42631975). That is a doctor's decision after a 24-h monitor.

**Hygia (Spain, 2020) claimed HR 0.55 (0.50-0.61)** [10.1093/eurheartj/ehz754](https://doi.org/10.1093/eurheartj/ehz754) (PMID 31641769) **and carries an expression of concern** [10.1093/eurheartj/ehaa339](https://doi.org/10.1093/eurheartj/ehaa339) (PMID 32318736). The full-text critique [10.1161/HYPERTENSIONAHA.121.17356](https://doi.org/10.1161/HYPERTENSIONAHA.121.17356) (PMID 34232677) lists: unclear randomisation that earlier papers did not describe; baseline imbalances; about 45% fewer cardiovascular and about 40% fewer NON-cardiovascular deaths, which BP timing cannot plausibly do; enrolment that grew from 5,000 to 19,000; a patent interest in ambulatory monitoring. The ethics committee found "no evidence of fraud" but could not verify the source data. The authors rebut [10.1080/07420528.2020.1781351](https://doi.org/10.1080/07420528.2020.1781351) (PMID 32684071). It is not retracted.

Coach line: "Take it at the time your doctor set and you will remember. Do not move it because of something you read." Strength: strong. Coach educates; only the doctor changes it. Catalogue: no entry found, NEW.

## 9. Interactions by medicine

| Medicine | Watch | Evidence |
|---|---|---|
| ARB (losartan, telmisartan) | Potassium salts and citrate (high potassium); arjuna adds to the effect; hibiscus and ginger raised losartan in rats [10.1080/00498254.2020.1729446](https://doi.org/10.1080/00498254.2020.1729446) (PMID 32048541). Hibiscus has been trialled alongside valsartan in CKD [10.22038/AJP.2024.23871](https://doi.org/10.22038/AJP.2024.23871) (PMID 38952776) | Potassium: unsourced here, see salt/potassium file. Losartan: animal-only |
| ACE inhibitor | Potassium salts; hibiscus, garlic, olive leaf add to the fall | Logic of additive effect; no interaction trial found |
| Diuretic | Hibiscus is itself mildly diuretic; fasting, sauna and heat add fluid loss; magnesium is lost in urine (already in catalogue) | Mostly unsourced |
| Beta-blocker | Green tea with nadolol; orange/apple juice with atenolol; sauna drops; reserpine/sarpagandha slows the pulse further (unsourced) | Human studies for the first two |
| Calcium-channel blocker | Melatonin with nifedipine (raises BP); grapefruit with felodipine; sesame oil blend additive with nifedipine | Human studies |
| Warfarin and other anticoagulants | Nattokinase: avoid. Garlic did not change warfarin in healthy volunteers [10.1038/bjp.2008.210](https://doi.org/10.1038/bjp.2008.210) (PMID 18516070), but case reports exist [10.2165/11317010-000000000-00000](https://doi.org/10.2165/11317010-000000000-00000) (PMID 19719333). Pomegranate, fenugreek: case reports. Green tea listed [10.1001/archinte.165.10.1095](https://doi.org/10.1001/archinte.165.10.1095) (PMID 15911722). CoQ10 did not change warfarin dose in a small crossover, PMID 12772396 | Mixed; INR check is the doctor's |
| Levothyroxine | Magnesium citrate/aspartate reduces absorption [10.1111/cts.70409](https://doi.org/10.1111/cts.70409) (PMID 41221788): separate doses. Psyllium: a small study found no clear malabsorption (80%, CI 64-95) [10.1089/thy.1998.8.667](https://doi.org/10.1089/thy.1998.8.667) (PMID 9737361), so spacing is caution, not proof. Soy: case report of higher dose need [10.4158/EP.7.3.193](https://doi.org/10.4158/EP.7.3.193) (PMID 11421567); newer review: little clinical impact [10.1016/j.eprac.2023.08.009](https://doi.org/10.1016/j.eprac.2023.08.009) (PMID 37633413). Ashwagandha shifts thyroid hormones [10.1089/acm.2017.0183](https://doi.org/10.1089/acm.2017.0183) (PMID 28829155), with thyrotoxicosis cases, one presenting as a fast heart rhythm [10.7759/cureus.23494](https://doi.org/10.7759/cureus.23494) (PMID 35475098). A racing pulse and rising systolic on ashwagandha deserves a TSH | Human |

## 10. Suspect or retracted data

- **Retracted:** aged garlic meta-analysis, Saadh 2024 [10.1016/j.prostaglandins.2024.106914](https://doi.org/10.1016/j.prostaglandins.2024.106914) (PMID 39437887); citrulline meta-analysis, Mahboobi 2019 [10.1038/s41371-018-0108-4](https://doi.org/10.1038/s41371-018-0108-4) (PMID 30206378).
- **Expression of concern:** Hygia (section 8). Indo-Mediterranean Diet Heart Study (R.B. Singh) [10.1016/S0140-6736(05)67006-7](https://doi.org/10.1016/S0140-6736%2805%2967006-7) (PMID 16054927). Statistical testing of an earlier diet trial found features "strongly suggestive of data fabrication" [10.1136/bmj.331.7511.267](https://doi.org/10.1136/bmj.331.7511.267) (PMID 16052019).
- **By the same lead author; not retracted, but I would not rely on them:** guava trials (-7.5/-8.5; PMID 8383769 and [10.1016/0002-9149(92)90763-o](https://doi.org/10.1016/0002-9149%2892%2990763-o) (PMID 1332463)), CoQ10 in hypertensives with heart disease [10.1038/sj.jhh.1000778](https://doi.org/10.1038/sj.jhh.1000778) (PMID 10204818), and the review ranking his diet above DASH [10.3390/nu15010046](https://doi.org/10.3390/nu15010046) (PMID 36615704). The finding about one trial does not prove anything about these; it is a reason for caution.
- **Implausible or inflated:** Pueraria -25/-11; sesame pooled with I2 99%; hibiscus pooled with I2 95%.

## 11. Catalogue entries my evidence contradicts or weakens (nothing was edited)

1. `claims/murray-coq10-magnesium-htn.yaml` (strong; CoQ10 -10 to -17, "comparable to medication") and `claims/coq10-deficient-39-percent-hypertensives.yaml`: downgrade. Cochrane 2016 NS; best modern pooling about -5.
2. `claims/magnesium-lowers-bp-dose-dependent.yaml`: the 2025 meta found no dose response. Reword to about -3/-2, more if medicated or low.
3. `claims/murray-olive-leaf-hibiscus-hawthorn-htn.yaml` (strong; "prescription-drug strength"): olive trial had no placebo; hibiscus about -7 with I2 95%. Remove the drug comparison. Same for `hibiscus-extract-comparable-to-captopril.yaml`, `hibiscus-aged-garlic-bp-natural-agents.yaml` (strong; also calls aged garlic "black garlic", which is a different product: unsourced), `olive-leaf-oleuropein-reduces-bp.yaml`.
4. `claims/murray-garlic-vitamin-c-htn.yaml` (strong), `claims/garlic-lowers-systolic-11mmhg.yaml`, `claims/vitamin-c-500mg-lowers-bp-5mmhg.yaml`: garlic about -5 overall; add the vitamin C plus grape seed warning, also to `claims/grape-seed-extract-lowers-blood-pressure-modestly.yaml`, `supplements/vitamin-c.yaml`, `supplements/grapeseed-extract.yaml`.
5. `claims/murray-omega3-bonito-htn.yaml` (strong) and `claims/omega-3-dha-reduces-24hr-ambulatory-bp.yaml`: omega-3 about -2.6/-1.6. The good flax evidence is for MILLED SEED 30 g, not a tablespoon of oil.
6. `supplements/melatonin.yaml`: the nifedipine finding is already in an uncommitted edit (not mine); keep it. `supplements/ashwagandha.yaml` already warns about hyperthyroidism and levothyroxine; nothing needed. `supplements/flax-seed.yaml`: add BP dose.
7. `claims/cinnamon-meta-analysis-cardiovascular-metabolic-risk-2025.yaml` (strong, includes BP): BP pooled results conflict.
8. `claims/if-improves-blood-pressure.yaml` and `claims/if-improves-blood-pressure-and-antioxidant-activity.yaml`: say "no better than ordinary calorie reduction".

## 12. The 5 findings most worth adding

1. **Hidden BP raisers in the supplement box:** vitamin C plus grape seed polyphenols (+4.8/+2.7), vitamin E in type 2 diabetes (+7/+5).
2. **Melatonin with nifedipine raised 24-h BP by 6.5/4.9.** Ask about sleep aids whenever a treated BP slips.
3. **Timing of the tablet does not change outcomes** (TIME, BedMed); Hygia is under an expression of concern.
4. **Milled flaxseed, 30 g/day, for months:** about -3 pooled, possibly more in hypertensives. Oil is not a substitute.
5. **Cheap Indian vegetarian staples give small, dependable falls:** isabgol about -2, pulses about -2. Pair with the Indian negatives: amla null, Ayurvedic formulas NS against placebo.

## 13. Popular ideas that do NOT hold up

- CoQ10 dropping BP by 10-17. Vitamin D for BP. Pycnogenol. Acupuncture (equals sham). Grounding.
- Amla, brahmi, moringa; tulsi has no trial. Arjuna is one 28-day trial of 44 people, not proof.
- Curd, probiotic yoghurt or fermented milk as BP treatment.
- Cocoa preventing hypertension (COSMOS null overall).
- Sauna, hot baths or leg heating giving a lasting drop. One session of humming breath.
- Fasting windows beating ordinary calorie reduction. Sit-stand desks alone.
- "As good as captopril or lisinopril" for hibiscus or olive leaf.
- Bedtime tablets halving heart attacks (Hygia). Black tea over the short term. Standard turmeric doses beyond 1-2 mmHg.

## 14. Unsourced (my knowledge or inference; check before use)

- Hyperkalaemia with potassium salts or citrate plus ACE inhibitor, ARB, spironolactone or kidney disease (standard teaching; no paper read here).
- Fasting plus diuretic, ACE inhibitor or ARB: low BP and kidney injury risk.
- Reserpine with beta-blockers: slow pulse. Reserpine and depression: modern evidence not read.
- Vegetarians have low taurine intake. Aged garlic differs from black garlic.
- Lactotripeptide and TM trials often have product- or movement-linked authors.
- Nattokinase bleeding risk with anticoagulants: searched, no human trial found.
- Liquorice (mulethi/yashtimadhu) raises BP and lowers potassium: well known, but no paper read here; my search failed. Worth confirming from the secondary-causes file.
- Adulterated "herbal" BP pills containing undeclared drugs: search returned nothing; not proof of absence.

## 15. What I could not access

Full texts (apart from two), so the mmHg for arjuna, cardamom, sheetali, stair climbing and the Indian sesame trials are missing. Sarpagandha against amlodipine has no published result that I found. CTRI and non-PubMed Indian journals were not searched. Several searches returned zero because the query was narrow, so "none found" means "not found in these PubMed searches".
