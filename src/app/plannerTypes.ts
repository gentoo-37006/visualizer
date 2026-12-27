export type ControlPoint = {
  id: string;
  nx: number;
  ny: number;
  poseName?: string;
  pathGeometry?: PathGeometry;
  segmentModifiers?: string;
  startControlOffsetNx?: number;
  startControlOffsetNy?: number;
  endControlOffsetNx?: number;
  endControlOffsetNy?: number;
  /** Legacy symmetric node handle, read only while migrating saved drafts. */
  controlOffsetNx?: number;
  controlOffsetNy?: number;
};

export type HeadingInterpolation = "constant" | "linear" | "tangential";
export type PathGeometry = "linear" | "spline";
export type PathHeadingField = "constant" | "start" | "end" | "startT" | "endT";
export type AutonActionMode = "submit" | "run" | "remove" | "wait";
export type AutonAlliance = "BLUE" | "RED";
export type PathActionTriggerMode = "submit" | "remove";

export type PathActionTrigger = {
  id: string;
  mode: PathActionTriggerMode;
  /** Full-path distance fraction in [0, 1]; keep the key for saved projects. */
  t: number;
  actionName: string;
};

export type Point = {
  id: string;
  name?: string;
  nx: number;
  ny: number;
  color: string;
  locked: boolean;
  hidden?: boolean;
  heading?: number;
  headingMode?: HeadingInterpolation;
  constantHeading?: number;
  startHeading?: number;
  endHeading?: number;
  linearStartT?: number;
  linearEndT?: number;
  tangentReversed?: boolean;
  /** Geometry of the final segment; earlier segments live in controlPoints. */
  pathGeometry?: PathGeometry;
  segmentModifiers?: string;
  segmentId?: string;
  /** Imported Kotlin calls, kept separately from the final segment. */
  pathModifiers?: string;
  startControlOffsetNx?: number;
  startControlOffsetNy?: number;
  endControlOffsetNx?: number;
  endControlOffsetNy?: number;
  /** Segments before the final segment. The legacy key is retained for saved-draft compatibility. */
  controlPoints?: ControlPoint[];
  controlsExpanded?: boolean;
  actionsExpanded?: boolean;
  poseName?: string;
  actionTriggers?: PathActionTrigger[];
};

export type AutonActionItem = {
  id: string;
  kind: "action";
  name: string;
  mode: AutonActionMode;
  timeout: number;
};

export type AutonPathItem = {
  id: string;
  kind: "path";
  timeout?: number;
  pointId: string;
};

export type AutonSequenceItem = AutonActionItem | AutonPathItem;

export type PlannerSnapshot = {
  points: Point[];
  sequenceItems: AutonSequenceItem[];
  alliance: AutonAlliance;
};

export type PlannerHistoryState = {
  undoStack: PlannerSnapshot[];
  redoStack: PlannerSnapshot[];
};

export type PersistedPlannerDraft = PlannerSnapshot & Partial<PlannerHistoryState>;

export type SimulationParameters = {
  maxForwardVelocity: number;
  maxStrafeVelocity: number;
  translationalAcceleration: number;
  translationalDeceleration: number;
  maxAngularVelocity: number;
  angularAcceleration: number;
  angularDeceleration: number;
};

export type DragTarget =
  | { kind: "point"; index: number }
  | { kind: "segmentEnd"; pathIndex: number; segmentIndex: number }
  | {
      kind: "segmentControl";
      pathIndex: number;
      segmentIndex: number;
      control: "start" | "end";
    };

export type FieldSize = {
  width: number;
  height: number;
};
