// What the API says about CI runners. The interface (web/) reads these types too, so both sides agree.

export type Forge = 'github' | 'gitlab' | 'forgejo' | 'gitea';

export interface Runner {
  id: number;
  forge: Forge;
  /** The repository for GitHub, the address of the forge for the others. */
  url: string;
  state: 'asked' | 'starting' | 'online' | 'failed' | 'deleting';
  /** Why it failed, in words for the person. */
  error: string | null;
  createdAt: string;
}

export interface RunnerList {
  /** How many this person may have. 0: the service is not open for them. */
  max: number;
  /** On our list of members. */
  member: boolean;
  runners: Runner[];
}

/** What a person sends to start a runner. The token never comes back. */
export interface NewRunner {
  forge: Forge;
  url: string;
  token: string;
  /** Forgejo: the UUID that a recent one shows with the token. */
  uuid?: string;
  /** Forgejo and Gitea: the labels of the runner, separated by commas. */
  labels?: string;
}
