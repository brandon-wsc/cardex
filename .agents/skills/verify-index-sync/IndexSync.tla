---- MODULE IndexSync ----
\* Model of reconcileSearchIndex plus the apply batch that marks
\* search_index_dirty, as written in term-index-sync.ts and maintain.ts.
\*
\* The sweep is the floor for a live doc: getByIds plus a fresh embed_hash
\* rebuilds every doc the snapshot saw in D1. Deletion has no such floor.
\* Vectorize exposes no listVectors, so a deleted doc's vector is removed
\* only because a mark named it. The drain therefore deletes the exact row
\* it snapshotted:
\*
\*   DELETE FROM search_index_dirty
\*   WHERE doc_kind = ? AND doc_id = ? AND queued_at = ?
\*
\* bound to the snapshotted row. The table's PRIMARY KEY (doc_kind, doc_id)
\* plus INSERT OR REPLACE means a re-mark overwrites that row. The
\* queued_at match is what makes the drain miss the replacement.
\*
\* One action per await boundary. Ghost vars (landed, replaced, classified,
\* orphaned, floorDebt) exist so a lost mark is a state predicate. replaced
\* records a generation INSERT OR REPLACE overwrote, so the schema's own
\* overwrite is not read as the drain deleting a mark. floorDebt records a
\* fact write that landed with no mark at all — the sweep is the only floor
\* for it, so quiescence does not count a state whose debt stands. TLC finds
\* no violations: every landed generation is still queued, was overwritten
\* by a later landing, or has been classified. A doc that left D1 is not
\* left in the index with nothing naming it, and a quiescent state has the
\* index matching D1.
EXTENDS Integers, FiniteSets, TLC

CONSTANTS Docs,       \* one doc. Both harms need exactly one.
          Kinds,      \* d1's kind. A singleton, because deleteByIds takes bare ids.
          Appliers,   \* two batches in flight, one each.
          MaxRuns,    \* one reconcile at a time. The cron does not re-enter.
          MaxGen,     \* one gen per landing, plus the pre-seeded mark.
          MaxMarks    \* the schema: one row per (doc_kind, doc_id).

\* The pre-seeded mark takes gen 1, so a run can start against an
\* already-queued delete. nextGen then hands out 2, 3, ...
ASSUME MaxMarks = 1 /\ MaxRuns = 1 /\ MaxGen >= 1 /\ Cardinality(Docs) = 1

\* Docs is a singleton, so the actions name the one doc without a
\* parameter. A second doc would be a symmetric copy and no new interaction.
Doc == CHOOSE d \in Docs : TRUE

VARIABLES live,        \* live[d]  in BOOLEAN — the doc's row is in D1
          index,       \* index[d] in BOOLEAN - a vector exists
          marks,       \* marks[d] in 0..MaxGen \union {"none"} - the one row
          nextGen,     \* the generation the next landing will stamp
          landed,      \* landed[d]     — gens a batch has inserted
          replaced,    \* replaced[d]   — gens a later INSERT OR REPLACE overwrote
          classified,  \* classified[d] — gens some run has acted on
          orphaned,    \* orphaned[d]   — a delete mark was wiped (latched)
          floorDebt,   \* floorDebt[d]  — live changed unmarked, unswept since
          appliedGen,  \* appliedGen[a] — the gen applier a stamped, or 0
          pc,          \* {"idle","reading","snapshotted","deleted","swept"}
          snap,        \* the dirty rows the SELECT returned
          snapLive,    \* D1 presence read in the same phase
          applierPc    \* applierPc[a] in {"idle","landed"}

vars == <<live, index, marks, nextGen, landed, replaced, classified, orphaned,
          floorDebt, appliedGen, pc, snap, snapLive, applierPc>>

\* Mid-stream, not empty. d1 was deleted by an earlier batch whose mark
\* is still queued; its vector has not been removed yet. The seeded mark
\* is itself a landed gen, or Init would already violate MarkNotLost.
Init ==
  /\ live       = [d \in Docs |-> FALSE]
  /\ index      = [d \in Docs |-> TRUE]
  /\ marks      = [d \in Docs |-> 1]
  /\ nextGen    = 2
  /\ landed     = [d \in Docs |-> {1}]
  /\ replaced   = [d \in Docs |-> {}]
  /\ classified = [d \in Docs |-> {}]
  /\ orphaned   = [d \in Docs |-> FALSE]
  /\ floorDebt  = [d \in Docs |-> FALSE]
  /\ appliedGen = [a \in Appliers |-> 0]
  /\ pc         = "idle"
  /\ snap       = [d \in Docs |-> "none"]
  /\ snapLive   = [d \in Docs |-> FALSE]
  /\ applierPc  = [a \in Appliers |-> "idle"]

\* db.batch(prepared): the fact patches, the dirtyMarkStatements, and the
\* status = 'applied' update, one D1 batch. present is the only
\* abstraction of patch contents — TRUE leaves the doc in D1, FALSE
\* removes it. A delete marks too, so the mark lands either way.
Apply(a, present) ==
  /\ applierPc[a] = "idle"
  /\ nextGen <= MaxGen
  /\ LET g == nextGen IN
       /\ marks'      = [marks EXCEPT ![Doc] = g]
       /\ live'       = [live  EXCEPT ![Doc] = present]
       /\ landed'     = [landed EXCEPT ![Doc] = @ \union {g}]
       /\ replaced'   = [replaced EXCEPT ![Doc] =
                           IF marks[Doc] = "none" THEN @ ELSE @ \union {marks[Doc]}]
       /\ nextGen'    = nextGen + 1
       /\ appliedGen' = [appliedGen EXCEPT ![a] = g]
       /\ applierPc'  = [applierPc EXCEPT ![a] = "landed"]
  /\ UNCHANGED <<index, classified, orphaned, floorDebt, pc, snap, snapLive>>

\* A fact write that never touched dirtyMarkStatements — an owner console
\* edit, a future code path. ADR 0015 holds the sweep responsible for it,
\* so the model must show the healing rather than assume every write is
\* marked. Only live = TRUE is taken: a mark-less delete has no floor,
\* since nothing can name the vector of a doc the index cannot list.
AdHocWrite ==
  /\ ~ live[Doc]
  /\ live'      = [live EXCEPT ![Doc] = TRUE]
  /\ floorDebt' = [floorDebt EXCEPT ![Doc] = TRUE]
  /\ UNCHANGED <<index, marks, nextGen, landed, replaced, classified,
                 orphaned, appliedGen, pc, snap, snapLive, applierPc>>

\* The dirty SELECT and the live-doc reads are two awaits, so they are two
\* actions. A batch or an unmarked write landing between them leaves snap
\* older than snapLive — a composite the run simply carries: the drain
\* binds only what snap read, and the sweep heals what snapLive saw.
SnapshotDirty ==
  /\ pc = "idle"
  /\ snap' = marks
  /\ pc'   = "reading"
  /\ UNCHANGED <<live, index, marks, nextGen, landed, replaced, classified,
                 orphaned, floorDebt, appliedGen, snapLive, applierPc>>

SnapshotLive ==
  /\ pc = "reading"
  /\ snapLive' = live
  /\ pc'       = "snapshotted"
  /\ UNCHANGED <<live, index, marks, nextGen, landed, replaced, classified,
                 orphaned, floorDebt, appliedGen, snap, applierPc>>

\* deleteByIds of dirty ids the snapshot saw absent from D1. The decision
\* reads snapLive, not live: a doc re-inserted after the snapshot is still
\* deleted here. The following sweep does not put it back either — entries
\* are built from the same snapshot. The surviving mark is the only reason
\* the next tick repairs it. Marks are not touched; the code deletes
\* vectors before it drains rows, so a throw here leaves the mark.
DeleteGone ==
  /\ pc = "snapshotted"
  /\ LET g == snap[Doc] IN
       index' = [index EXCEPT ![Doc] =
                   IF g # "none" /\ (~ snapLive[Doc]) THEN FALSE ELSE index[Doc]]
  /\ pc' = "deleted"
  /\ UNCHANGED <<live, marks, nextGen, landed, replaced, classified,
                 orphaned, floorDebt, appliedGen, snap, snapLive, applierPc>>

\* embedHash, getByIds, embedBatched, upsert — one step. Hash and vector
\* values are not state, so the only modeled effect is that every doc the
\* snapshot saw live ends with its vector present. A doc the snapshot did
\* not see is untouched. floorDebt clears when the doc's current truth is
\* what the snapshot saw; a write landing mid-run keeps the debt for the
\* next run.
Sweep ==
  /\ pc = "deleted"
  /\ index' = [index EXCEPT ![Doc] = IF snapLive[Doc] THEN TRUE ELSE index[Doc]]
  /\ floorDebt' = [floorDebt EXCEPT ![Doc] =
                     IF live[Doc] = snapLive[Doc] THEN FALSE ELSE floorDebt[Doc]]
  /\ pc' = "swept"
  /\ UNCHANGED <<live, marks, nextGen, landed, replaced, classified,
                 orphaned, appliedGen, snap, snapLive, applierPc>>

\* The proven drain. The DELETE matches the row only when it still carries
\* the snapshotted generation. A re-mark that replaced it is not deleted.
\* The generation is still classified: the run acted on that snapshot.
Drain ==
  /\ pc = "swept"
  /\ LET g == snap[Doc] IN
       /\ marks' = [marks EXCEPT ![Doc] =
                      IF g # "none" /\ marks[Doc] = g THEN "none" ELSE marks[Doc]]
       /\ classified' = [classified EXCEPT ![Doc] =
                           IF g # "none" THEN @ \union {g} ELSE @]
  /\ pc' = "idle"
  /\ UNCHANGED <<live, index, nextGen, landed, replaced, orphaned,
                 floorDebt, appliedGen, snap, snapLive, applierPc>>

Next ==
  \/ \E a \in Appliers : Apply(a, TRUE) \/ Apply(a, FALSE)
  \/ AdHocWrite
  \/ SnapshotDirty
  \/ SnapshotLive
  \/ DeleteGone
  \/ Sweep
  \/ Drain

Spec == Init /\ [][Next]_vars

\* --- invariants ---------------------------------------------------------

\* Every generation a batch landed is still the queued row, was overwritten
\* by a later INSERT OR REPLACE, or was classified by a run. A gen in none
\* of the three was deleted by a drain that did not match on it. Finding:
\* remark-wiped.
MarkNotLost ==
  \A d \in Docs :
    \A g \in landed[d] :
      g \in classified[d] \/ g \in replaced[d] \/ marks[d] = g

\* A doc that left D1 is not left in the index with nothing naming it.
\* orphaned is the latch for the case the drain already destroyed the
\* evidence. The second clause catches the form still visible in state:
\* an absent doc, a live vector, no mark, no run in flight. Finding:
\* orphan-vector.
DeleteObserved ==
  \A d \in Docs :
    (~ orphaned[d]) /\ (index[d] /\ (~ live[d]) => marks[d] # "none" \/ pc # "idle")

\* Quiescence agrees. Quiescent means no run in flight, no mark queued,
\* and no unmarked write the sweep has not healed — a floorDebt is work a
\* later tick still owes, not quiescence. Not a liveness claim: it does
\* not say a quiescent state is reached. A failure here under the proven
\* drain means the spec has drifted from the function. No finding name —
\* the check exits 1.
Converged ==
  pc = "idle" /\ (\A d \in Docs : marks[d] = "none" /\ ~ floorDebt[d]) =>
    \A d \in Docs : index[d] <=> live[d]

=============================================================================
