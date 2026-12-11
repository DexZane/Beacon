package core

import (
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"
)

// ValidateSnapshot opens a candidate SQLite backup file read-only and verifies integrity + core tables.
func ValidateSnapshot(snapshotPath string) error {
	if strings.TrimSpace(snapshotPath) == "" {
		return errors.New("快照文件路径不能为空")
	}
	absPath, err := filepath.Abs(snapshotPath)
	if err != nil {
		return err
	}
	dsn := fmt.Sprintf("file:%s?mode=ro&_pragma=busy_timeout(3000)", filepath.ToSlash(absPath))
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return fmt.Errorf("无法打开 SQLite 快照: %w", err)
	}
	defer db.Close()

	var integrity string
	if err := db.QueryRow(`PRAGMA integrity_check`).Scan(&integrity); err != nil {
		return fmt.Errorf("SQLite 完整性校验失败: %w", err)
	}
	if !strings.EqualFold(strings.TrimSpace(integrity), "ok") {
		return fmt.Errorf("快照数据库损坏: %s", integrity)
	}

	required := []string{"settings", "auth_users", "nodes"}
	for _, tbl := range required {
		var name string
		err := db.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, tbl).Scan(&name)
		if err != nil {
			return fmt.Errorf("快照缺少核心数据表 %q，非合法 Beacon core.db 备份", tbl)
		}
	}
	return nil
}

// MigrateNodeData copies custom metadata, billing, traffic quota & traffic ledger from sourceID to targetID.
func (s *Store) MigrateNodeData(sourceID, targetID string, deleteSource bool) error {
	sourceID = strings.TrimSpace(sourceID)
	targetID = strings.TrimSpace(targetID)
	if sourceID == "" || targetID == "" || sourceID == targetID {
		return errors.New("源节点与目标节点 ID 无效或相同")
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var (
		name, groupName, tagsJSON, region, trafficLimitType, currency, provider, remark string
		trafficLimit, expiredAt, mutedUntil                                             int64
		trafficResetDay, bandwidthMbps, billingCycle, autoRenew, sortOrder              int
		price                                                                           float64
	)
	err = tx.QueryRow(`
		SELECT name, group_name, tags_json, region,
		       traffic_limit, traffic_limit_type, traffic_reset_day, bandwidth_mbps,
		       billing_cycle, price, currency, expired_at, auto_renew,
		       provider, remark, sort_order, muted_until
		FROM nodes WHERE id = ?
	`, sourceID).Scan(
		&name, &groupName, &tagsJSON, &region,
		&trafficLimit, &trafficLimitType, &trafficResetDay, &bandwidthMbps,
		&billingCycle, &price, &currency, &expiredAt, &autoRenew,
		&provider, &remark, &sortOrder, &mutedUntil,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("源节点不存在")
	}
	if err != nil {
		return err
	}

	var targetExists int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM nodes WHERE id = ?`, targetID).Scan(&targetExists); err != nil {
		return err
	}
	if targetExists == 0 {
		return errors.New("目标节点不存在")
	}

	now := time.Now().Unix()
	if _, err := tx.Exec(`
		UPDATE nodes
		SET name = ?, group_name = ?, tags_json = ?, region = COALESCE(NULLIF(?, ''), region),
		    traffic_limit = ?, traffic_limit_type = ?, traffic_reset_day = ?, bandwidth_mbps = ?,
		    billing_cycle = ?, price = ?, currency = ?, expired_at = ?, auto_renew = ?,
		    provider = ?, remark = ?, sort_order = ?, muted_until = ?,
		    config_version = config_version + 1, updated_at = ?
		WHERE id = ?
	`,
		name, groupName, tagsJSON, region,
		trafficLimit, trafficLimitType, trafficResetDay, bandwidthMbps,
		billingCycle, price, currency, expiredAt, autoRenew,
		provider, remark, sortOrder, mutedUntil, now, targetID,
	); err != nil {
		return err
	}

	// Inherit source traffic ledger accumulated usage as offset on target node.
	var (
		periodKey                     string
		accIn, accOut, offIn, offOut  int64
	)
	err = tx.QueryRow(`
		SELECT period_key, acc_in, acc_out, offset_in, offset_out
		FROM node_traffic_ledgers WHERE node_id = ?
	`, sourceID).Scan(&periodKey, &accIn, &accOut, &offIn, &offOut)
	if err == nil {
		totalIn := accIn + offIn
		totalOut := accOut + offOut
		if totalIn < 0 {
			totalIn = 0
		}
		if totalOut < 0 {
			totalOut = 0
		}
		if _, err := tx.Exec(`
			INSERT INTO node_traffic_ledgers(node_id, period_key, acc_in, acc_out, offset_in, offset_out, last_raw_in, last_raw_out, last_uptime, updated_at)
			VALUES (?, ?, 0, 0, ?, ?, 0, 0, 0, ?)
			ON CONFLICT(node_id) DO UPDATE SET
				period_key = excluded.period_key,
				offset_in = node_traffic_ledgers.offset_in + excluded.offset_in,
				offset_out = node_traffic_ledgers.offset_out + excluded.offset_out,
				updated_at = excluded.updated_at
		`, targetID, periodKey, totalIn, totalOut, now); err != nil {
			return err
		}
	}

	// Re-point alert events so node timeline stays continuous.
	_, _ = tx.Exec(`UPDATE alert_events SET node_id = ?, node_name = ? WHERE node_id = ?`, targetID, name, sourceID)

	if deleteSource {
		if _, err := tx.Exec(`DELETE FROM node_traffic_ledgers WHERE node_id = ?`, sourceID); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM nodes WHERE id = ?`, sourceID); err != nil {
			return err
		}
	}

	return tx.Commit()
}
