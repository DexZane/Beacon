package ts

import (
	"errors"
	"strings"
)

// MigrateNodeHistory re-attributes historical metrics and probe points from sourceID to targetID.
func (s *Store) MigrateNodeHistory(sourceID, targetID string) error {
	sourceID = strings.TrimSpace(sourceID)
	targetID = strings.TrimSpace(targetID)
	if sourceID == "" || targetID == "" || sourceID == targetID {
		return errors.New("invalid source or target node ID")
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`
		INSERT OR IGNORE INTO metric_points(node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, net_total_in, net_total_out, load1, uptime)
		SELECT ?, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, net_total_in, net_total_out, load1, uptime
		FROM metric_points WHERE node_id = ?
	`, targetID, sourceID); err != nil {
		return err
	}
	if _, err := tx.Exec(`
		INSERT OR IGNORE INTO metric_points_5m(node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, net_total_in, net_total_out, load1, uptime)
		SELECT ?, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, net_total_in, net_total_out, load1, uptime
		FROM metric_points_5m WHERE node_id = ?
	`, targetID, sourceID); err != nil {
		return err
	}
	if _, err := tx.Exec(`
		INSERT OR IGNORE INTO probe_points(node_id, task_id, ts, latency_ms)
		SELECT ?, task_id, ts, latency_ms
		FROM probe_points WHERE node_id = ?
	`, targetID, sourceID); err != nil {
		return err
	}
	if _, err := tx.Exec(`
		INSERT OR IGNORE INTO probe_points_5m(node_id, task_id, ts, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist)
		SELECT ?, task_id, ts, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist
		FROM probe_points_5m WHERE node_id = ?
	`, targetID, sourceID); err != nil {
		return err
	}
	if _, err := tx.Exec(`
		INSERT OR IGNORE INTO probe_points_1h(node_id, task_id, ts, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist)
		SELECT ?, task_id, ts, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist
		FROM probe_points_1h WHERE node_id = ?
	`, targetID, sourceID); err != nil {
		return err
	}
	if _, err := tx.Exec(`
		INSERT OR IGNORE INTO uptime_buckets_5m(node_id, bucket_ts)
		SELECT ?, bucket_ts
		FROM uptime_buckets_5m WHERE node_id = ?
	`, targetID, sourceID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM metric_summary_5m WHERE node_id = ?`, targetID); err != nil {
		return err
	}
	if _, err := tx.Exec(`
		INSERT INTO metric_summary_5m(
			bucket_ts, node_id, sample_count, cpu_sum, ram_used_sum, net_in_sum, net_out_sum
		)
		SELECT CAST(ts / 300 AS INTEGER) * 300 AS bucket_ts,
		       node_id,
		       COUNT(*),
		       TOTAL(cpu),
		       TOTAL(ram_used),
		       TOTAL(net_in_bps),
		       TOTAL(net_out_bps)
		FROM metric_points
		WHERE node_id = ?
		GROUP BY bucket_ts, node_id
	`, targetID); err != nil {
		return err
	}

	return tx.Commit()
}
