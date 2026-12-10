package matcher

import "beacon/internal/protocol"

// Matches 判断节点（group + tags）是否命中声明式选择器。
// 当 groups 和 tags 均为空时表示匹配全部节点；否则同时满足非空约束。
func Matches(group string, tags []string, sel protocol.SelectorRule) bool {
	if len(sel.Groups) > 0 {
		ok := false
		for _, g := range sel.Groups {
			if g == group {
				ok = true
				break
			}
		}
		if !ok {
			return false
		}
	}
	if len(sel.Tags) > 0 {
		if len(tags) == 0 {
			return false
		}
		if len(tags)*len(sel.Tags) <= 64 {
			ok := false
			for _, want := range sel.Tags {
				for _, t := range tags {
					if t == want {
						ok = true
						break
					}
				}
				if ok {
					break
				}
			}
			if !ok {
				return false
			}
		} else {
			tagSet := make(map[string]struct{}, len(tags))
			for _, t := range tags {
				tagSet[t] = struct{}{}
			}
			ok := false
			for _, want := range sel.Tags {
				if _, exists := tagSet[want]; exists {
					ok = true
					break
				}
			}
			if !ok {
				return false
			}
		}
	}
	return true
}
