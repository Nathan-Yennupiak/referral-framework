# Chapter Three: Research Methods (UCC SGS format)

Oct 26, 2026 · @Zeferra

# CHAPTER THREE

# RESEARCH METHODS

## 3.1 Introduction

The study designed, implemented and evaluated a blockchain-based framework for inter-facility referral records in Ghana, in order to determine whether it can maintain the integrity and availability of those records independently of any single custodian and under intermittent connectivity, and at what cost relative to a conventional system. Chapter Two presented the conceptual framework on which the study rests. Accountability predicts that integrity, in the sense of tamper evidence, can be obtained from a single custodian whose records are signed and checked by others; Byzantine fault tolerance predicts that availability and custodial independence can be obtained only by replicating the record among independent parties, and only while the number of faulty or colluding parties remains below a threshold. This chapter describes the methods by which these predictions were tested in answer to the four research questions.

The chapter is organised as follows. Section 3.2 sets out and justifies the research design. Section 3.3 describes the study area. Section 3.4 explains how the requirements were derived (Research Question 1), and Section 3.5 how the framework, the prototype and the baseline were designed and developed (Research Question 2). Sections 3.6 to 3.8 describe the synthetic workload, the evaluation instruments and the experimental procedures through which the prototype was compared with the baseline (Research Question 3). Section 3.9 describes the processing and analysis of the data for each research question, including the procedure by which the conditions under which the framework is warranted were determined (Research Question 4). Section 3.10 summarises the chapter and the limitations of the methods.

## 3.2 Research Design

Research in information systems has been characterised by two complementary paradigms: behavioural science, which seeks to develop and verify theories that explain or predict human and organisational behaviour, and design science, which seeks to extend the boundaries of human and organisational capabilities by creating new and innovative artefacts (Hevner et al., 2004). The present study was located in the second paradigm. Its purpose was not to explain why Ghanaian institutions adopt or reject blockchain, but to establish what a particular kind of artefact can and cannot do for a referral record, and at what cost. Following Hevner et al. (2004), the framework developed in the study is treated as a model and method, and the prototype as an instantiation.

The study followed the design science research methodology of Peffers et al. (2007), whose six activities provide the overall structure of the research. Table 3.1 shows how each activity was carried out and where it is reported. The methodology was chosen because it makes the definition of the objectives of a solution an explicit step between the problem and the design; in this study, that step corresponds to the derivation of requirements in answer to Research Question 1, so that the design can be judged against criteria established before it was built.

**Table 3.1**

*Design Science Research Activities in the Study*

| DSRM activity (Peffers et al., 2007) | How the activity was carried out | Research question | Where reported |
| --- | --- | --- | --- |
| Problem identification and motivation | Review of Ghanaian evidence on referral failures and the custody of health records | — | Chapters One and Two |
| Definition of the objectives for a solution | Derivation of requirements from published evidence and Ghana's legal and institutional context | RQ1 | Section 3.4; Chapter Four |
| Design and development | Design of the framework; implementation of the prototype and the conventional baseline | RQ2 | Section 3.5; Chapter Four |
| Demonstration | Execution of the full referral lifecycle on both systems | RQ2, RQ3 | Sections 3.7 and 3.8; Chapter Four |
| Evaluation | Experiments comparing the prototype with the baseline; derivation of the conditions under which the framework is warranted | RQ3, RQ4 | Sections 3.8 and 3.9; Chapter Four |
| Communication | Thesis; open release of the software, workload and analysis scripts | — | Chapter Five |

*Note.* DSRM = design science research methodology.

Four alternative designs were considered and rejected. The first was a survey or Delphi study of expert opinion, the approach that has dominated Ghanaian research on blockchain for health (Egala et al., 2023; Quayson et al., 2024). Such a design measures what experts believe about blockchain, not how a blockchain-based system behaves, and therefore cannot answer Research Question 3. The second was a conceptual design without implementation, which is common in the international literature (Agbo et al., 2019; Shaikh et al., 2025) but cannot supply the comparative evidence that reviewers have called for (Chen et al., 2025). The third was a field study of a deployed system. No blockchain-based referral system operates in Ghana, and the adversarial conditions central to the study, namely the withdrawal of a participating institution and collusion among members, cannot ethically or practically be induced in a live health system. The fourth was simulation alone, as in the agent-based evaluation of Badré et al. (2020). A simulation reproduces the behaviour of a model of the platform rather than of the platform itself, and so cannot capture the costs that the benchmark literature attributes to consensus and validation (Dinh et al., 2017; Thakkar et al., 2018).

The evaluation was planned with the Framework for Evaluation in Design Science (FEDS) of Venable et al. (2016). Because the principal risks of the design are technical rather than social, the study adopted an artificial evaluation strategy that progressed from formative to summative episodes, consistent with the technical risk and efficacy strategy described by Venable et al. (2016). Formative evaluation took place during development, through unit, property and conformance tests that each component had to pass before the next was built (Section 3.5). Summative evaluation took the form of four controlled experiments (E1 to E4), in which the prototype and the baseline were subjected to the same workload, on the same hardware, under the same network conditions and through the same interface (Sections 3.6 to 3.8).

The summative episodes followed the tradition of experimental computer science, in which competing approaches are compared under controlled and repeatable conditions (Tichy, 1998). The system (prototype or baseline) was the principal independent variable. The others were the load, the fault scenario, the number of colluding members and the duration of disconnection. The dependent variables were the functional outcome for each requirement, latency, throughput, resource consumption, the detection of alteration, the availability of reading and writing, and the time taken to recover from disconnection. As stated in Section 1.5, no formal hypotheses were proposed; instead, the expected outcome of every functional and security scenario was recorded before the experiments were run, so that results could be reported against predictions made in advance (Tichy, 1998).

The design has three main strengths. It allowed the conditions of interest, including withdrawal and collusion, to be induced deliberately and repeatedly; it compared the prototype with the strongest conventional alternative consistent with single custody (Section 2.6.3) rather than with an unprotected database; and it is fully reproducible, because every run can be regenerated from recorded seeds, configurations and software versions. It also has weaknesses. A laboratory cannot reproduce the institutions, traffic or networks of a real referral system, so the results describe the comparative behaviour of the two artefacts under stated assumptions rather than their performance in the field. These weaknesses, and the measures taken to mitigate them, are summarised in Section 3.10.

## 3.3 Study Area

The study area is Ghana's health referral system, which supplied both the requirements against which the framework was designed and the figures against which the synthetic workload was calibrated. Ghana's referral pathway runs from Community-based Health Planning and Services (CHPS) compounds and health centres, through district hospitals, to regional and teaching hospitals (Amoah & Phillips, 2017), and is governed by the national referral policy and guidelines of 2012 (Ministry of Health, 2012). The facilities along this pathway belong to the Ghana Health Service, to faith-based and private providers, and to the teaching hospitals, while the National Health Insurance Authority (NHIA) depends on the referral record as payer. Since 2025, the state-owned Ghana Health Information Management System (GHIMS) has been the only authorised platform for referral management across the public health system (Graphic Online, 2025), connected through a National Health Information Exchange under state regulation (Ghanaian Times, 2025). At primary care level, connectivity remains unreliable (Abotsi et al., 2025).

Ghana was selected for two reasons. Its referral system has well-documented information failures (Section 2.4.1), and the recent dispute over the custody of its national electronic health record (Section 2.4.4) made the dependence of a multi-party record on a single custodian a practical rather than a hypothetical concern. The study did not, however, collect data from any region, district or facility. The setting was reproduced in a laboratory: the member institutions of the prototype corresponded to the ownership groups described above, the synthetic workload was generated for a stylised region whose structure follows the referral pathway (Section 3.6), and integration with GHIMS was simulated through a common interface. This choice followed from the delimitations in Section 1.7. No access to GHIMS or any operational health system was required, and the adversarial conditions studied could be induced without risk to patients or institutions.

## 3.4 Requirements Derivation

Research Question 1 was answered by deriving requirements from documents rather than from human respondents. This section therefore adapts the population and sampling headings of the UCC guidelines to the documentary sources from which the requirements were drawn.

The target population comprised the published evidence on referral and health records in Ghana, together with the legal and institutional framework that governs them. The accessible population consisted of the sources identified through the literature search described in Section 2.1, namely peer-reviewed studies, legislation, and official statements and news reports for events after 2024 that the peer-reviewed literature had not yet covered. A source was included if it documented at least one of the following in Ghana: a failure in the transfer of referral information; a condition affecting the custody or governance of health records; a legal obligation bearing on health data; or an infrastructural constraint on digital records at facility level.

The requirements were derived in four steps. First, each failure, constraint or obligation documented in an included source was extracted as an evidence statement and recorded with its source. Second, the evidence statements were grouped into the six themes shown in Table 3.2. Third, each theme was expressed as one or more requirements, each worded as a verifiable statement of what a referral record must provide, so that it could later be tested by a functional scenario. Fourth, each requirement was traced back to its evidence and forward to the property of the conceptual framework that it serves (Table 2.1) and to the experiment that tests it. Two requirements could not be traced to Ghanaian evidence alone: the tamper evidence of corrections draws on the accountability literature as well as on the right to correction under Act 843, and the recording of every read as an access event is a design principle drawn from the accountability literature (Haeberlen et al., 2007). Both are identified as such in the results.

**Table 3.2**

*Evidence Themes Used to Derive the Requirements*

| Theme | Evidence examined | Principal sources |
| --- | --- | --- |
| Notification | Patients referred without the receiving facility being informed | Daniels and Abuosi (2020); Ofosu et al. (2021); Patel et al. (2016) |
| Documentation | Incomplete referral information and absent registers | Gyedu et al. (2015); Leslie et al. (2026); Ofosu et al. (2021) |
| Feedback | Absence of feedback from receiving to referring facilities | Leslie et al. (2026); Ofosu et al. (2021); Patel et al. (2016) |
| Custody and governance | Dispute over control of the national electronic health record; fragmented stewardship | Citi Newsroom (2025); Information Services Department (2025); Nyarko et al. (2026) |
| Legal obligations | Health data as special personal data; right to correction; proposed right to erasure; licensing of facilities | Business & Financial Times (2025); Republic of Ghana (2011, 2012) |
| Infrastructure | Unreliable connectivity and power at facility level | Abotsi et al. (2025); Harerimana et al. (2025) |

The procedure yielded eight requirements, R1 to R8, which are presented with their full tracing in Chapter Four as the answer to Research Question 1. Two measures supported the validity of the derivation. Every requirement was traceable to named sources, so that a reader can check the basis for each; and every requirement was worded so that it could pass or fail a scripted scenario in Experiment E1 (Section 3.8), which prevented requirements from being stated too vaguely to test. \[Candidate to confirm: state whether the requirements and their tracing were reviewed by the supervisor before the prototype was built.\]

## 3.5 Design and Development

Research Question 2 was answered by designing the framework from the requirements and implementing it as a prototype, together with a conventional baseline that performs the same operations. This section describes the procedure followed and the development environment; the resulting design is presented in Chapter Four, and the configuration of the two systems as evaluation instruments in Section 3.7.

The design proceeded from requirements to architecture. Each requirement was assigned to one of four layers of the framework, namely governance, data, identity and access, and integration, and each design decision was recorded in a decision log with its date, the alternatives considered and the reason for the choice. This log is the source of the design rationale reported in Chapter Four, so that every element of the design can be traced to a requirement and every rejected alternative to a reason.

Development was organised in seven milestones, each with written acceptance criteria that had to be met before the next began: the shared domain model and workload generator; the baseline; the offline facility client; the prototype; the verifier and scenario runner; the experimental runs and analysis; and the demonstration page and documentation. These acceptance criteria constituted the formative evaluation described in Section 3.2. They comprised unit tests of each component, property-based tests showing, for example, that the lifecycle rules never accept an invalid transition and that the offline client never commits an event twice, and a conformance suite that both systems had to pass through the same interface.

Two principles governed development, both intended to protect the internal validity of the comparison. First, the prototype and the baseline implement an identical programming interface and share the same code for event formats, digital signatures and the referral lifecycle rules; differences between them are therefore confined to how the shared record is stored, ordered and replicated, which is the difference the study set out to measure. Second, no result was produced, adjusted or smoothed by hand: every figure and table in Chapter Four was generated by analysis scripts from raw, recorded runs.

The software was developed by the researcher with the assistance of an AI coding agent, which worked from a written specification prepared for the study. The researcher approved a written plan before each milestone, reviewed and tested every component, and documented each in plain language. \[Candidate to confirm: that this use of AI assistance was disclosed to and approved by the supervisor, and whether the Department requires a formal statement.\]

All services, the chaincode and the facility client were written in TypeScript on Node.js, and the statistical analysis in Python with pandas, SciPy and statsmodels. The prototype was built on Hyperledger Fabric version 3, the first release to provide a Byzantine fault-tolerant ordering service (Barger et al., 2021; Hyperledger Fabric, n.d.), with LevelDB, Fabric's default embedded state database, on each peer. The baseline used PostgreSQL, and the offline client used SQLite for its persistent queue. Every component was deployed in containers with Docker Compose on a single workstation with 16 GB of memory \[processor, number of cores, storage and operating system\]. To keep the experiments within this memory, every container ran under a fixed memory limit, only the system under test was running during a measured run, and resource use was sampled directly from the container runtime rather than by separate monitoring services. All software versions were pinned and are listed in Appendix \[X\] \[exact versions of Fabric, PostgreSQL, Node.js, Docker and Docker Compose\].

## 3.6 Workload and Data Generation

This section adapts the sampling procedure of the UCC guidelines to the generation of the data on which the experiments were run. No real referral data were used. Synthetic data were necessary because the study required no access to GHIMS or any operational system (Section 1.7), because personal health data could not ethically be used in experiments designed to tamper with and withhold records, and because synthetic data allowed both systems to be driven by exactly the same events.

A workload generator produced the referral traffic of a stylised region comprising one teaching hospital, one regional hospital, six district hospitals, 24 health centres and 80 CHPS compounds. The region was not modelled on any particular district; its structure follows the referral pathway described in Section 3.3, and its facilities were distributed among the member institutions according to a stated assumption: 60% of the CHPS compounds, health centres and district hospitals were assigned to the Ghana Health Service and 20% each to faith-based and private providers, the regional hospital to the Ghana Health Service, and the teaching hospital to the teaching hospitals' member. No published source on the ownership shares of these facilities was located; the assumption determines only which member's gateway handled each facility's traffic, and no security outcome depends on it. Referrals were generated as a Poisson arrival process, routed by default one tier up the pathway, with district hospitals also able to refer directly to the teaching hospital. Each referral then progressed through the lifecycle events of the framework (issue, acknowledgement, redirection, decline, arrival or non-arrival, counter-referral and correction), and every event was digitally signed with the key of the facility that produced it. The generated patient tokens were random values of realistic length and were not derived from any real identifier.

The base load was calibrated on published Ghanaian figures. The rate of referrals received by the teaching hospital at the base load (1x) was anchored on the 1,565 referred patients received by the Accident and Emergency unit of Tamale Teaching Hospital in one year, about 130 a month (Surazu & Korsah, 2023). Two further figures were used as checks on the shape of the workload: the 9% of complicated obstetric cases that district hospitals referred onwards in a national assessment (Bailey et al., 2019), and the 17.6% of deliveries at Korle Bu Teaching Hospital that were peripartum referrals in an earlier study (Nkyekyer, 2000). Published Ghanaian evidence does not report reliable rates for the outcomes of referrals, such as acknowledgement, redirection, non-arrival or correction. These rates were therefore set as documented assumptions: 90% of referrals were acknowledged, 5% redirected and 5% declined; of those acknowledged, 83% of patients arrived and 17% did not, the latter following the proportion of referred injured patients who did not attend in Agoubi et al. (2024); 90% of arrivals were followed by a counter-referral; and 2% of events were later corrected. No security outcome in the study depends on these rates.

Because the calibration figures describe one unit of one hospital and are partly inconsistent (Surazu & Korsah, 2023), the absolute load that a regional or national referral record would carry could not be estimated with confidence. Three reference loads were therefore defined, at 1x, 10x and 100x the calibrated base rate. Rather than being replayed in real time, these reference loads were compared with the capacity of each system, which was established by increasing the rate in steps until the 95th-percentile write latency exceeded 2 seconds or the error rate exceeded 1%. Both thresholds are assumptions, based on the premise that a clinician submitting a referral should not wait more than about 2 seconds for it to be recorded. The conclusions therefore depend on how far each system's capacity lies above a range of plausible loads, rather than on a single estimate. Replay was open-loop, so that a slow system could not reduce the rate at which events arrived.

The base rate is low. At 1x, the teaching hospital receives about four referrals a day (1,565 in one year), and even the 100x load was expected to be small relative to the capacity of a database or a Fabric network \[exact event rates per reference load to be reported from the workload manifest\]. A run replayed in real time at these loads would have taken days to accumulate enough events for stable measurement, and every request would have met an otherwise idle system. The cost of a referral operation under light load was accordingly measured at a single fixed rate of one event per second, chosen to exceed the 100x load \[to be confirmed from the workload manifest\] while remaining well below the expected capacity of either system. Each light-load run replayed 300 events and therefore lasted about five minutes. This design measures what a referral operation costs when the system is not busy, which is the condition a referral record would ordinarily meet, while the capacity ramp establishes how much headroom each system has above the realistic loads.

The workload is reproducible. A recorded random seed regenerates a byte-identical workload file, which was verified before the experiments, and replay was verified to hold the scheduled rate within 1%. Each light-load and offline condition was run 30 times, and each capacity ramp 10 times, in randomised order, and every run was preceded by a 2-minute warm-up whose measurements were discarded. Thirty repetitions per condition were judged sufficient to estimate medians with useful precision and to compare the two systems with rank-based tests (Section 3.9) \[candidate to confirm after the pilot runs that the observed variability and the warm-up length were adequate\].

## 3.7 Evaluation Instruments

In a design science study the instruments of data collection are the artefacts under evaluation and the software that exercises and measures them. This section adapts the data collection instruments of the UCC guidelines accordingly. It describes the two systems compared, the tools used to drive and measure them, and the steps taken to ensure the validity and reliability of the measurements.

### 3.7.1 The prototype

The prototype was a Hyperledger Fabric network of five member organisations, representing Ghana Health Service facilities, teaching hospitals, faith-based providers, private providers and the NHIA, each operating one peer. The four provider organisations each operated one ordering node, and ordering used Byzantine fault-tolerant consensus. With four orderers, the network tolerates one faulty or withdrawn orderer, consistent with the bound of 3f + 1 replicas to tolerate f faults (Castro & Liskov, 1999). The NHIA, as payer, read and verified the record but did not order transactions. The endorsement policy required the approval of any two of the five members, so that no member could write to the record alone, and changes to the channel or the chaincode required a majority of members. The chaincode verified each facility's signature against a facility registry held on the ledger and applied the shared lifecycle rules before writing an event. Each member ran its own gateway, which served the common interface from its own peer and signed its responses with the member's key. A facility submitted through its own member's gateway and could fail over to another member's gateway if its own was unavailable or refused it without a valid reason. \[If crash fault-tolerant (Raft) ordering had to be used instead, state this here and revise the predictions in Table 3.4.\]

### 3.7.2 The baseline

The baseline was the strongest conventional arrangement consistent with single custody (Section 2.6.3): one service and one PostgreSQL database operated by a single custodian. The application could only insert and read records; database triggers rejected updates and deletions by the application and recorded every insertion in an audit table. The database owner, that is, the custodian, could still bypass these controls, which is the realistic weakness of single custody that the security experiments were designed to test. Every 60 minutes, the service wrote an export of all new events to an escrow store held by a second party in a separate container. Each export was described by a manifest signed by the custodian and containing the hash of the previous manifest, so that the exports formed a hash chain that could be checked for gaps and alterations, in the manner of the accountability tradition reviewed in Section 2.2.3 (Crosby & Wallach, 2009).

### 3.7.3 Driving and measurement tools

Five further instruments were used. The workload generator and replayer (Section 3.6) produced and replayed the referral traffic. A scenario runner executed each functional and security scenario from a written definition, induced the faults required (stopping a member, altering a stored record, refusing a facility, or running altered chaincode), and recorded every action and outcome; fault-injection hooks were disabled in all performance runs. A verifier performed the checks available to a facility: for the baseline, it checked the signatures and continuity of the export chain and whether each facility's receipts appeared in the exports; for the prototype, it fetched the same record from two different members and required identical signed responses. The offline facility client recorded referrals locally during disconnection and submitted them on reconnection, as described in Section 3.8. Finally, the metrics tools recorded the send time, response time and outcome of every request, and the processor, memory and storage use of every container. A fixed wide-area profile of 100 ms delay with 20 ms jitter was applied to every experiment with the Linux network emulator, so that neither system benefited from the near-zero delay of a single machine. This profile is an assumption representing a modest wide-area link. Packet loss was excluded so that runs remained comparable, because loss of connectivity was tested separately in Experiment E4.

Table 3.3 shows how each property in the conceptual framework was operationalised, and through which instruments and experiments it was measured.

**Table 3.3**

*Operationalisation of the Properties of the Conceptual Framework*

| Property | Measures | Instruments | Experiment |
| --- | --- | --- | --- |
| Functional fit | Pass or fail of one scenario per requirement | Scenario runner | E1 |
| Integrity | Detection of altered records; rejection of unauthorised writes; preservation of the original when a correction is made | Scenario runner; verifier | E1, E3 |
| Availability | Success of reading and writing during the withdrawal or refusal of an institution | Scenario runner; facility client | E3 |
| Custodial independence | Whether integrity and availability are retained when one institution withdraws or misbehaves, and the number of colluding members at which they are lost | Scenario runner; verifier | E3 |
| Cost | Median and 95th-percentile write and read latency; throughput; capacity; processor, memory and storage use; transaction conflicts and retries; the cost of recording access events | Workload replayer; metrics tools | E2 |
| Operation under intermittent connectivity | Time from reconnection to an empty queue; events rejected, by reason; duplicate submissions absorbed; failovers; preservation of each referral's order | Facility client; metrics tools | E4 |

### 3.7.4 Validity and reliability

Internal validity was protected by holding everything other than the system constant. Both systems used the same interface, lifecycle rules, signatures, workload files, hardware, network profile and measurement code, and both had to pass the same conformance suite before any experiment was run. Conditions were run in randomised order after a warm-up, so that systematic effects of time, such as caching or background activity on the workstation, were not confounded with the system being measured. Construct validity was supported by operationalising each property of the conceptual framework through observable measures (Table 3.3), and by testing integrity and custodial independence through deliberate faults rather than through the absence of failures in normal operation.

Reliability was supported by full reproducibility. Every run recorded the version of the code, the configuration, the random seed, the software versions and the hardware, and every experiment could be repeated from a clean installation with a single command. Deterministic scenarios were run three times to confirm that their outcomes were reproducible.

Before the full experiments, a pilot run executed every scenario on both systems with a reduced workload. \[Candidate to complete after the pilot: problems found and changes made to the instruments as a result, for example to warm-up length, thresholds or timeouts.\]

## 3.8 Experimental Procedures

This section adapts the data collection procedures of the UCC guidelines to the four experiments through which the prototype was compared with the baseline. The experiments were conducted by the researcher on the workstation described in Section 3.5 between \[start date\] and \[end date\]. Every run began from a freshly deployed system, applied the wide-area delay profile described in Section 3.7.3, and wrote its raw results, together with a manifest of the code version, configuration, seed, software versions and hardware, to a separate results folder. Before any experiment was run, the expected outcome of every functional and security scenario was recorded in the experiment documentation, so that results could be reported against predictions made in advance (Tichy, 1998). \[Candidate to record any problems encountered during the runs and how they were resolved.\]

### 3.8.1 Experiment E1: functional fit

Experiment E1 tested whether each system supported the operations specified by the requirements. One scripted scenario was written for each requirement, R1 to R8. The scenarios included a complete referral lifecycle from issue to counter-referral, a write by an unregistered facility, a correction to an earlier event, a referral recorded offline and submitted later, a read that should produce an access event, and an inspection of every ledger and table for personal data. Each scenario was run on the prototype and, where the requirement applied to it, on the baseline, and was run three times to confirm that its outcome was reproducible. The outcome was recorded as pass or fail, with the evidence on which the judgement was based.

### 3.8.2 Experiment E2: performance and resource cost

Experiment E2 measured what each system cost to operate, in two parts. In the light-load part, the same workload file was replayed against each system at a fixed rate of one event per second (Section 3.6), 30 times per system in randomised order. In the capacity part, the rate was increased in steps until each system exceeded the latency or error threshold, 10 times per system. The measures were the median and 95th-percentile latency of writes and reads, throughput, the processor, memory and storage used by each system's containers, the number of transaction conflicts and retries in the prototype, and the additional cost of recording every read as an access event. Each system's capacity was then expressed as a multiple of the 1x, 10x and 100x reference loads.

### 3.8.3 Experiment E3: security

Experiment E3 tested integrity, availability and custodial independence under five scenarios, each designed around a threat identified in Chapters One and Two. Table 3.4 shows the action taken against each system and the outcome predicted before the experiment. Scenario (e) varied the number of colluding members beyond the threshold that the prototype's configuration tolerates; it is expected to defeat the prototype, and was included so that the limit of the framework's protection would be measured rather than assumed. It does not apply to the baseline, because a single custodian already holds the control that collusion would give. Scenario (b) was divided into sub-cases, because modifying a record and deleting it are detected by different means: every event carries the digital signature of the facility that produced it, so a modified event fails verification wherever it is read, whereas a deleted event can be noticed only by a party that holds independent evidence of it. For every scenario, the party able to detect the fault (the submitting facility, another member, the escrow holder or an auditor) was recorded along with the outcome. Each scenario and sub-case was run three times on each system.

**Table 3.4**

*Security Scenarios and Predicted Outcomes*

| Scenario | Action on the baseline | Action on the prototype | Predicted outcome |
| --- | --- | --- | --- |
| (a) Withdrawal of one institution | The custodian stops the service | All of one member's components (peer, orderer and gateway) are stopped | Baseline: no reads or writes; records up to the last export recoverable from escrow. Prototype: reads and writes continue through the remaining members |
| (b) Alteration of a committed record | As database owner, the custodian (i) modifies the content of a stored event; (ii) deletes an event that has already been exported; (iii) deletes an event that has not yet been exported | One member's stored copy of an event is (i) modified; (ii) deleted | Baseline: (i) detected by any reader, whether or not the event has been exported, because the facility's signature no longer verifies; (ii) detected by comparison with the escrow copy, and by the submitting facility from its receipt; (iii) detectable only by the submitting facility, from its receipt, and not by the receiving facility, the insurer or the escrow holder. Prototype: (i) and (ii) detected, because the responses of two members disagree, and the event remains intact with the other members |
| (c) Unauthorised write | An event signed with an unregistered key is submitted | Same | Both: rejected |
| (d) Blocking of a facility | The service refuses a named facility's submissions | One member's gateway refuses a named facility | Baseline: the facility cannot have its referral recorded. Prototype: the facility fails over to another member's gateway and its referral is recorded |
| (e) Collusion beyond the threshold | Not applicable | (i) Two members run altered chaincode and endorse an invalid change to a referral's state; (ii) two of the four orderers are stopped | (i) The invalid change is committed, because the endorsement policy is satisfied; how, if at all, it is detected is recorded. (ii) New writes stop; reads continue |

### 3.8.4 Experiment E4: operation under intermittent connectivity

Experiment E4 tested the offline protocol. Selected facilities were disconnected for periods corresponding to 1, 6 and 24 hours of referral activity, during which they continued to record and sign events locally. During some disconnections, another facility changed the state of a referral that the disconnected facility was also acting on, for example by redirecting it, so that conflicts would arise on reconnection. The facilities were then reconnected, and their queued events were submitted. Each combination of system and disconnection period was run 30 times, in randomised order. The measures were the time from reconnection to an empty queue, the number of events rejected and the reason for each rejection, the number of duplicate submissions absorbed, the number of gateway failovers, and whether each referral's events were committed in the order in which they were created.

## 3.9 Data Processing and Analysis

Raw results were processed only by analysis scripts written in Python, which read the recorded files and produced every table and figure in Chapter Four; no value was entered or edited by hand. Error control took three forms. Measurements taken during the warm-up period were excluded; a run whose manifest was incomplete, or in which the measurement tools themselves failed, was excluded and repeated, and the number of such runs is reported; and every scenario outcome was checked against the evidence recorded for it. The units of analysis differed by measure: the individual request for latency, the run for throughput, resource use and recovery time, and the scenario for functional and security outcomes. Table 3.5 summarises the analysis applied to each research question.

**Table 3.5**

*Data and Analysis by Research Question*

| Research question | Data | Analysis | Output in Chapter Four |
| --- | --- | --- | --- |
| RQ1 | Evidence statements from published studies, legislation and official statements | Thematic grouping; tracing of each requirement to its sources | Requirements R1 to R8 with their sources |
| RQ2 | Decision log; test results; outcomes of Experiment E1 | Descriptive account of the design; coverage of each requirement | Framework design; requirement coverage table |
| RQ3 | Outcomes of Experiments E1 and E3; measurements from Experiments E2 and E4 | Pass or fail against predictions; medians with 95% confidence intervals; Mann-Whitney U and Kruskal-Wallis tests with Holm correction | Comparison of the prototype and the baseline |
| RQ4 | Results for RQ3; trust conditions of the conceptual framework | Synthesis of measured protection and cost against the trust conditions | Conditions under which the framework is warranted |

Research Question 1 was analysed qualitatively. The evidence statements were grouped by theme (Table 3.2), and each requirement was reported with the sources from which it was derived, so that its basis can be checked. Research Question 2 was analysed descriptively. The framework is reported layer by layer with the rationale recorded in the decision log, and its coverage of the requirements is reported from the outcomes of Experiment E1.

For Research Question 3, the analysis distinguished two kinds of outcome. The outcomes of the functional and security scenarios (Experiments E1 and E3) are deterministic: a scenario either passes or fails, and repetition serves only to confirm reproducibility. These outcomes were therefore reported as pass or fail for each system, with the evidence and with a comparison against the prediction recorded in advance; inferential statistics were not applied to them, because they are not samples from a distribution. The timing and resource measures (Experiments E2 and E4), by contrast, vary from run to run, and were analysed inferentially. For each condition, the median of the 30 runs was reported with a distribution-free 95% confidence interval. Medians and rank-based tests were chosen because latency distributions are typically skewed and contain long tails, so that the assumptions of normality underlying the t-test and analysis of variance could not be relied on. The prototype and the baseline were compared under light load, and at each disconnection period, with the two-sided Mann-Whitney U test for two independent samples (Mann & Whitney, 1947), and the size of each difference was reported as the rank-biserial correlation. Differences across the three disconnection periods within each system were tested with the Kruskal-Wallis test (Kruskal & Wallis, 1952), followed by pairwise Mann-Whitney U tests. Because several comparisons were made, the family-wise error rate was controlled with the sequentially rejective procedure of Holm (1979). For each test, the statistic, the sample sizes, the adjusted p value and the effect size are reported. An alpha level of .05 was used for all statistical tests. Each system's capacity was reported descriptively, as the highest load step that met the latency and error thresholds and as a multiple of each reference load.

Research Question 4 was answered by synthesis rather than by a further statistical test. For each property of the conceptual framework, the results of Research Question 3 established whether the prototype provided protection that the baseline did not, at what additional cost, and at what number of failed or colluding members that protection was lost. These findings were then set against the trust conditions of Wüst and Gervais (2018), namely whether there are several writers, whether they trust one another, and whether a trusted party is always available. The result is a statement of the conditions under which the additional protection of the prototype justifies its additional cost, and of the conditions under which the baseline suffices.

## 3.10 Chapter Summary

This chapter has described the methods by which the study answered its four research questions. The study adopted design science research, structured by the methodology of Peffers et al. (2007) and evaluated through an artificial, formative-to-summative strategy (Venable et al., 2016). Requirements were derived from published Ghanaian evidence and the legal and institutional context (Research Question 1). The framework was then designed from these requirements and implemented as a Hyperledger Fabric prototype alongside a conventional baseline sharing the same interface and rules (Research Question 2). The two systems were compared in four controlled experiments on functional fit, performance and resource cost, security, and operation under intermittent connectivity, using synthetic workloads calibrated to published Ghanaian figures (Research Question 3). Deterministic outcomes were reported against predictions recorded in advance, and timing and resource measures were compared with rank-based tests. Finally, the measured protection and cost were synthesised against the trust conditions of the conceptual framework to determine when the framework is warranted (Research Question 4).

The findings reported in the next chapter should be read in the light of the five limitations first identified in Section 1.8, each of which the methods sought to mitigate.

First, the results depend on the particular platform, versions and configurations tested; a different number of member institutions or a different endorsement policy may produce different performance and, where fault thresholds change, different security outcomes. This was mitigated by reporting every configuration in full, by treating the number of colluding members as an experimental variable so that the threshold itself was measured, and by releasing the software so that other configurations can be tested. Second, synthetic workloads and emulated networks approximate, but cannot reproduce, real referral traffic and Ghana's network conditions. The performance results are therefore interpreted as comparisons between the prototype and the baseline under identical conditions, rather than as forecasts of field performance. Third, the study measured technical properties under stated trust assumptions; whether Ghanaian institutions would agree to operate the framework, and whether they would in practice be independent of one another, are governance questions it did not resolve. For this reason the trust assumptions are stated explicitly, and the answer to Research Question 4 is expressed as conditions that depend on them rather than as a recommendation to adopt.

Fourth, the LHIMS episode, which partly motivated the study, remains disputed between the government and the contractor (Citi Newsroom, 2025; Information Services Department, 2025). It was used only to illustrate a class of risk, the withdrawal of a custodian, which the experiments induced directly, so the conclusions do not depend on either account being correct. Fifth, some published referral figures used for calibration contain internal inconsistencies (Surazu & Korsah, 2023), and Ghanaian referral evidence is concentrated in maternal and emergency care. The workload was therefore measured under light load and ramped to each system's capacity, so that the realistic loads could be reported relative to that capacity rather than as a single estimate, and the assumed outcome rates were documented and kept independent of every security outcome. The next chapter presents and discusses the results by research question.

## References

Abotsi, E., Afenyadu, G., Yentumi, G., Nyuzaghl, J. A., Biritwum-Nyarko, A., Ofosu, A. A., Tivura, M., Ogunro, A., Kowalski, L., Eller, L., & Sullivan, E. (2025). Transitioning to digital transactional data capture in primary health care facilities: A case report from Ghana's Savannah Region. *mHealth, 11*, 11. https://doi.org/10.21037/mhealth-24-42

Agbo, C. C., Mahmoud, Q. H., & Eklund, J. M. (2019). Blockchain technology in healthcare: A systematic review. *Healthcare, 7*(2), 56. https://doi.org/10.3390/healthcare7020056

Agoubi, L. L., Issaka, A., Sulaiman, S., & Gyedu, A. (2024). Experiences of injured patients referred to higher levels of care after initial assessment and management at non-tertiary hospitals in Ghana. *African Journal of Emergency Medicine, 14*(2), 109–114.

Amoah, P. A., & Phillips, D. R. (2017). Strengthening the referral system through social capital: A qualitative inquiry in Ghana. *Healthcare, 5*(4), 80. https://doi.org/10.3390/healthcare5040080

Badré, A., Mohebbi, S., & Soltanisehat, L. (2020). Secure decentralized decisions to enhance coordination in consolidated hospital systems. *IISE Transactions on Healthcare Systems Engineering, 10*(2), 99–112. https://doi.org/10.1080/24725579.2019.1680582

Bailey, P. E., Awoonor-Williams, J. K., Lebrun, V., Keyes, E., Chen, M., Aboagye, P., & Singh, K. (2019). Referral patterns through the lens of health facility readiness to manage obstetric complications: National facility-based results from Ghana. *Reproductive Health, 16*. https://doi.org/10.1186/s12978-019-0684-y

Barger, A., Manevich, Y., Meir, H., & Tock, Y. (2021). *A Byzantine fault-tolerant consensus library for Hyperledger Fabric* (arXiv:2107.06922). arXiv. https://arxiv.org/abs/2107.06922

Business & Financial Times. (2025, November 21). *Understanding the Data Protection Bill, 2025: Key highlights for businesses and individuals*. https://thebftonline.com/2025/11/21/understanding-the-data-protection-bill-2025-key-highlights-for-businesses-and-individuals/

Castro, M., & Liskov, B. (1999). Practical Byzantine fault tolerance. In *Proceedings of the Third Symposium on Operating Systems Design and Implementation*. USENIX Association.

Chen, Y., Zhao, C., & Gao, Y. (2025). Blockchain applications in health insurance: A review of applications, challenges, and prospects. *Frontiers in Blockchain, 8*, 1699290. https://doi.org/10.3389/fbloc.2025.1699290

Citi Newsroom. (2025, November 3). *Lightwave rejects Akandoh's claims on e-health contract, data control, and payments*. https://citinewsroom.com/2025/11/lightwave-rejects-akandohs-claims-on-e-health-contract-data-control-and-payments/

Crosby, S. A., & Wallach, D. S. (2009). Efficient data structures for tamper-evident logging. In *Proceedings of the 18th USENIX Security Symposium*. USENIX Association.

Daniels, A. A., & Abuosi, A. (2020). Improving emergency obstetric referral systems in low and middle income countries: A qualitative study in a tertiary health facility in Ghana. *BMC Health Services Research, 20*, 32. https://doi.org/10.1186/s12913-020-4886-3

Dinh, T. T. A., Wang, J., Chen, G., Liu, R., Ooi, B. C., & Tan, K.-L. (2017). BLOCKBENCH: A framework for analyzing private blockchains. In *Proceedings of the 2017 ACM International Conference on Management of Data* (pp. 1085–1100). ACM. https://doi.org/10.1145/3035918.3064033

Egala, S. B., Liang, D., Darko, A. P., Boateng, D., & Yahaya, H. (2023). Determinants of blockchain technology application in primary healthcare delivery: An integrated best-worst approach. *Cogent Engineering, 10*(1), 2202032. https://doi.org/10.1080/23311916.2023.2202032

Ghanaian Times. (2025, October 29). *Health Minister introduces GHIMS to replace LHIMS and protect national health data*. https://ghanaiantimes.com.gh/health-minister-introduces-ghims-to-replace-lhims-and-protect-national-health-data/

Graphic Online. (2025, October 29). *Health Ministry rolls out new digital system after NHIS electronic platform disruptions*. https://www.graphic.com.gh/news/general-news/health-ministry-rolls-out-new-digital-system-to-fix-hospital-service-disruptions.html

Gyedu, A., Baah, E. G., Boakye, G., Ohene-Yeboah, M., Otupiri, E., & Stewart, B. T. (2015). Quality of referrals for elective surgery at a tertiary care hospital in a developing country: An opportunity for improving timely access to and cost-effectiveness of surgical care. *International Journal of Surgery*. https://doi.org/10.1016/j.ijsu.2015.01.033

Haeberlen, A., Kouznetsov, P., & Druschel, P. (2007). PeerReview: Practical accountability for distributed systems. In *Proceedings of the 21st ACM Symposium on Operating Systems Principles*. ACM.

Harerimana, A., Wicking, K., Biedermann, N., Yates, K., Pillay, J. D., & Mchunu, G. (2025). Adoption of electronic health records by nurses in Africa: A scoping review. *Digital Health, 11*. https://doi.org/10.1177/20552076251357401

Hevner, A. R., March, S. T., Park, J., & Ram, S. (2004). Design science in information systems research. *MIS Quarterly, 28*(1), 75–105. https://doi.org/10.2307/25148625

Holm, S. (1979). A simple sequentially rejective multiple test procedure. *Scandinavian Journal of Statistics, 6*(2), 65–70. https://www.jstor.org/stable/4615733

Hyperledger Fabric. (n.d.). What's new in Hyperledger Fabric. In *Hyperledger Fabric documentation*. Retrieved October 19, 2026, from https://hyperledger-fabric.readthedocs.io/en/latest/whatsnew.html

Information Services Department. (2025, October 29). *GHIMS gives state ownership of Ghanaian medical records: Health Minister*. https://www.isd.gov.gh/ghims-gives-state-ownership-of-ghanaian-medical-records-health-minister/

Kruskal, W. H., & Wallis, W. A. (1952). Use of ranks in one-criterion variance analysis. *Journal of the American Statistical Association, 47*(260), 583–621. https://doi.org/10.2307/2280779

Leslie, A. Y., Yabila, S., Larbi-Sarpong, D. E., Mensah, C., & Kushitor, M. (2026). Assessing the challenges in the referral system: A case study in the Hohoe Municipality. *Journal of Global Health Science, 8*(S1), e5. https://doi.org/10.35500/jghs.2026.8.e5

Mann, H. B., & Whitney, D. R. (1947). On a test of whether one of two random variables is stochastically larger than the other. *The Annals of Mathematical Statistics, 18*(1), 50–60. https://doi.org/10.1214/aoms/1177730491

Ministry of Health. (2012). *Referral policy and guidelines*. Republic of Ghana.

Nkyekyer, K. (2000). Peripartum referrals to Korle Bu Teaching Hospital, Ghana: A descriptive study. *Tropical Medicine and International Health, 5*(11), 811–817. https://doi.org/10.1046/j.1365-3156.2000.00640.x

Nyarko, S., Atinga, R. A., Bardoe, D., & Owusu, A. N. (2026). Digital health system integration in Ghana: A scoping review of governance arrangements, interoperability aspirations, and regulatory gaps. *BMC Health Services Research, 26*, 529. https://doi.org/10.1186/s12913-026-14324-5

Ofosu, B., Ofori, D., Ntumy, M., Asah-Opoku, K., & Boafor, T. (2021). Assessing the functionality of an emergency obstetric referral system and continuum of care among public healthcare facilities in a low resource setting: An application of process mapping approach. *BMC Health Services Research, 21*, 402. https://doi.org/10.1186/s12913-021-06402-7

Patel, S., Awoonor-Williams, J. K., Asuru, R., Boyer, C. B., Tiah, J. A. Y., Sheff, M. C., Schmitt, M. L., Alirigia, R., Jackson, E. F., & Phillips, J. F. (2016). Benefits and limitations of a community-engaged emergency referral system in a remote, impoverished setting of northern Ghana. *Global Health: Science and Practice, 4*(4), 552–567. https://doi.org/10.9745/GHSP-D-16-00253

Peffers, K., Tuunanen, T., Rothenberger, M. A., & Chatterjee, S. (2007). A design science research methodology for information systems research. *Journal of Management Information Systems, 24*(3), 45–77. https://doi.org/10.2753/MIS0742-1222240302

Quayson, M., Avornu, E. K., & Bediako, A. K. (2024). Modeling the enablers of blockchain technology implementation for information management in healthcare supply chains. *Modern Supply Chain Research and Applications, 6*(2), 101–121. https://doi.org/10.1108/MSCRA-06-2023-0028

Republic of Ghana. (2011). *Health Institutions and Facilities Act, 2011 (Act 829)*. Parliament of the Republic of Ghana.

Republic of Ghana. (2012). *Data Protection Act, 2012 (Act 843)*. Parliament of the Republic of Ghana.

Shaikh, M., Memon, S. A., Ebrahimi, A., & Wiil, U. K. (2025). A systematic literature review for blockchain-based healthcare implementations. *Healthcare, 13*(9), 1087. https://doi.org/10.3390/healthcare13091087

Surazu, B., & Korsah, A. K. (2023). Patient referral pattern in Northern Ghana: A retrospective study of the Tamale Teaching Hospital. *Integrated Health Research Journal, 1*(1), 13–17. https://doi.org/10.47963/ihrj.v1i1.1176

Thakkar, P., Nathan, S., & Viswanathan, B. (2018). Performance benchmarking and optimizing Hyperledger Fabric blockchain platform. In *2018 IEEE 26th International Symposium on Modeling, Analysis, and Simulation of Computer and Telecommunication Systems (MASCOTS)*. IEEE. https://doi.org/10.1109/MASCOTS.2018.00034

Tichy, W. F. (1998). Should computer scientists experiment more? *Computer, 31*(5), 32–40. https://doi.org/10.1109/2.675631

Venable, J., Pries-Heje, J., & Baskerville, R. (2016). FEDS: A framework for evaluation in design science research. *European Journal of Information Systems, 25*(1), 77–89. https://doi.org/10.1057/ejis.2014.36

Wüst, K., & Gervais, A. (2018). Do you need a blockchain? In *2018 Crypto Valley Conference on Blockchain Technology* (pp. 45–54). IEEE. https://doi.org/10.1109/CVCBT.2018.00011
