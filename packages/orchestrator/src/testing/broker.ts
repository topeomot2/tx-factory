// A broker where every call fails unless the test gives it.
import type { Broker } from "../broker.ts";

export function fakeBroker(given: Partial<Broker>): Broker {
  const no = (name: string) => () =>
    Promise.reject(new Error(`unexpected broker call: ${name}`));
  return {
    approvedIssues: no("approvedIssues"),
    controls: no("controls"),
    issue: no("issue"),
    openPullFor: no("openPullFor"),
    openPull: no("openPull"),
    comment: no("comment"),
    label: no("label"),
    merge: no("merge"),
    ...given,
  };
}
