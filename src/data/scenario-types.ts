import type {
  ConfigChangeRecord,
  DeployRecord,
  LogLevel,
  Row,
  SeriesName,
  Service,
  TableName,
} from './schema';
import type { KeyName } from './keys';

/** A hand-placed log line. The generator merges it into the stream and assigns its id. */
export interface PlantedLog {
  ts: string;
  service: Service;
  level: LogLevel;
  host: string;
  /** Body only (see LogRecord.text), at most 200 characters. */
  text: string;
  /** If set, `keys.json[tag]` becomes this line's id. One line per tag. */
  tag?: KeyName;
}

/** Explicit metric values, one per 5-minute point. They replace the generated background. */
export interface MetricPatch {
  series: SeriesName;
  points: Array<{ ts: string; value: number | null }>;
}

/** Drop background log lines in a window so a planted story is not contradicted by noise. */
export interface LogSuppression {
  service: Service;
  from: string;
  to: string;
  /** Only suppress lines whose body contains this text. */
  textContains: string;
}

/** What `scenario.ts` hands to `generate.ts`. All of it is invented, explicit and sorted by the generator. */
export interface ScenarioOutput {
  logs: PlantedLog[];
  suppress: LogSuppression[];
  metricPatches: MetricPatch[];
  /** Explicit ids (DEP-0231, DEP-0232, ...). Background deploys must not reuse them. */
  deploys: DeployRecord[];
  /** Explicit ids (CFG-0420, ...). */
  configChanges: ConfigChangeRecord[];
  /** Upserts by primary key into the generated tables. Scenario rows win over background rows. */
  tableRows: Partial<Record<TableName, Row[]>>;
  /** Ids that are known without log numbering: DEP, CFG, ROW and MET ids. Log keys use `tag`. */
  keys: Partial<Record<KeyName, string>>;
}
