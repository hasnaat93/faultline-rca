---
kind: runbook
title: Runbook: log shipping
---
# Log shipping

Every service writes logs on its own host. A log shipper on each host reads the file and sends the lines to the central log store. On-call engineers read the central store. The files on the hosts are rotated after one day.

The shipper keeps a buffer of 10 minutes of lines in memory while the central store cannot be reached. When the connection returns, the buffer is sent. Lines older than the buffer are dropped and never sent. A shipper that is down loses everything written while it is down, even when the service itself kept running.

Every gap longer than a few minutes is recorded in the log_coverage table with the service, the from and to times and a reason, such as shipper_down or host_reboot. A row there means the central store holds no lines for that service in that window. A search that returns nothing inside the window proves nothing.

Metrics built from shipped lines are also missing for the same window. The points show as null, not as zero. A null is not a good value and not a bad one. It means nobody measured, so do not read a drop to null as recovery.

Ignore any line whose timestamp is more than a minute ahead of the central store clock. The system clock on each host is set by NTP, but a host that has just rebooted can drift for a few minutes. Such lines are kept and sorted by their own timestamp.

To recover lines from a gap, ask the depot team for the host files before they rotate. Handheld devices keep their own log for 3 days, and the depot team can pull it from the device manager. After that the lines are gone.
