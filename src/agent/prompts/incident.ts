import type { IncidentReport } from '../../data/schema';

/**
 * The incident report as both roles see it: labelled fields, the reporter's message last and
 * unchanged. One formatter, so the reviewer reads exactly what the orchestrator read.
 */
export function formatIncident(incident: IncidentReport): string {
  return [
    'Incident report',
    `id: ${incident.id}`,
    `title: ${incident.title}`,
    `reported_at: ${incident.reported_at}`,
    `reporter: ${incident.reporter}`,
    'message:',
    incident.message,
  ].join('\n');
}
