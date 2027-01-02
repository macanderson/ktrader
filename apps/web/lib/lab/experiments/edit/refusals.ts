/**
 * What a person reads in a form of the Lab in place of the words for an agent, by the reason
 * of the refusal: those of a capability name commands. `refusals.test.ts` finds every reason
 * that the capabilities of the forms can give, so a new one gets its line here or there.
 */
const PICK_THE_WRONG_ONE =
  'If that one is wrong, pick it under "Takes the place of".'

const REFUSALS: Readonly<Record<string, string>> = {
  tested_already:
    "This was tested already: another experiment has the same subject, data and difference. Look it up in the list.",
  id_taken: "Another experiment has this short name. Choose another one.",
  unseen_experiments:
    "There are others on this subject that you have not looked at yet.",
  no_experiment: "This experiment is not in the registry.",
  plan_fixed:
    "There is a reading, so the plan is fixed. Register a new experiment that goes on from this one.",
  not_whole: "Say what came out: a verdict and a result.",
  contradicts_judge:
    "The reading that decides says the opposite. Choose what it says, or add a reading that takes its place.",
  contradicts_verdict:
    'The experiment is done, and this reading says the opposite of its verdict. Set it to running under "Write down how it stands" first, then add the reading again.',
  judged_on_sealed_weeks:
    "It rests on the weeks that are held back, so nobody writes down how it ends before the January test.",
  reading_not_added: `This reading is there already, or there is one that decides. ${PICK_THE_WRONG_ONE}`,
  judged_already: `There is a reading that decides already. ${PICK_THE_WRONG_ONE} Test new days with a new experiment.`,
  differs: `There is a reading from the same place with other numbers. ${PICK_THE_WRONG_ONE} If this one measures something else, say so in "What was measured".`,
  corrects_nothing:
    "The reading that this one takes the place of was replaced in the meantime. Load the page again, then pick another one.",
  outside_data:
    "The data of this experiment ends earlier than this reading. Test new days with a new experiment.",
  done_already: "It is done, so it takes no reading that decides.",
  other_metric:
    "The plan names another number that decides. Measure that one, or add this reading as one that only looks.",
  in_future: "The server was not ready for it. Try again.",
  no_version: "There is no such version of a strategy.",
  no_step: "This step is not there any more. Load the page again.",
  too_many_steps:
    "An experiment takes 100 steps, so none was added. Put several into one.",
  no_program:
    "There is no such program in the data repository. Check its path, and push it to main there.",
  no_study_plan:
    "This program has no PLAN.md with a hypothesis beside it or above it. Add one that names this experiment, and push it to main.",
  other_experiment:
    "The PLAN.md of this program does not name this experiment. Name it there and push it to main, or choose another program.",
  other_hypothesis:
    "The PLAN.md of this program has another hypothesis than this experiment. It has to be there word for word. Change it and push it to main.",
  not_registered:
    "The PLAN.md of this program names another experiment that is not registered. Register that one, or take it out of the plan.",
  study_not_started:
    "GitHub did not say that the study started. Look at the runs of the Study workflow before you try again. When it happens each time, LAB_GITHUB_TOKEN may have run out.",
  bad_request:
    "Coding sessions cannot work with the model that the agent of the app has. Choose another provider in its settings.",
  no_lab_token:
    "The server has no key for GitHub yet, so it cannot start a study. Set LAB_GITHUB_TOKEN, or let an agent work on it.",
  no_database: "No database is connected, so nothing was changed.",
  no_experiment_registry:
    "The database has no table for experiments yet. It comes with the next deploy.",
}

/** Null for a reason that no form was known to meet: the words of the capability have to do then. */
export const refusalWords = (reason: string): string | null =>
  Object.hasOwn(REFUSALS, reason) ? (REFUSALS[reason] ?? null) : null
