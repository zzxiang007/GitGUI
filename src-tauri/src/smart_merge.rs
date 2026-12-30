const MAX_LINES: usize = 300;

#[derive(Clone, Debug)]
struct LineEdit {
    start: usize,
    end: usize,
    repl: Vec<String>,
}

fn split_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        Vec::new()
    } else {
        text.split('\n').map(|s| s.to_string()).collect()
    }
}

fn diff_edits(base: &[String], side: &[String]) -> Vec<LineEdit> {
    let n = base.len();
    let m = side.len();
    let w = m + 1;
    let mut dp = vec![0i32; (n + 1) * w];
    if n > 0 && m > 0 {
        for i in (0..n).rev() {
            for j in (0..m).rev() {
                dp[i * w + j] = if base[i] == side[j] {
                    dp[(i + 1) * w + j + 1] + 1
                } else {
                    dp[(i + 1) * w + j].max(dp[i * w + j + 1])
                };
            }
        }
    }
    let mut matches: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    let mut j = 0usize;
    while i < n && j < m {
        if base[i] == side[j] {
            matches.push((i, j));
            i += 1;
            j += 1;
        } else if dp[(i + 1) * w + j] >= dp[i * w + j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    let mut edits: Vec<LineEdit> = Vec::new();
    let mut pb = 0usize;
    let mut ps = 0usize;
    for (b, s) in matches {
        if b > pb || s > ps {
            edits.push(LineEdit { start: pb, end: b, repl: side[ps..s].to_vec() });
        }
        pb = b + 1;
        ps = s + 1;
    }
    if pb < n || ps < m {
        edits.push(LineEdit { start: pb, end: n, repl: side[ps..m].to_vec() });
    }
    edits
}

fn same_edit(a: &LineEdit, b: &LineEdit) -> bool {
    a.start == b.start && a.end == b.end && a.repl.len() == b.repl.len() && a.repl == b.repl
}

pub fn smart_merge_block(base: &str, local: &str, remote: &str) -> Option<String> {
    let b = split_lines(base);
    let l = split_lines(local);
    let r = split_lines(remote);
    if b.len() > MAX_LINES || l.len() > MAX_LINES || r.len() > MAX_LINES {
        return None;
    }
    let local_edits = diff_edits(&b, &l);
    let remote_edits = diff_edits(&b, &r);
    if local_edits.is_empty() || remote_edits.is_empty() {
        return None;
    }
    let mut merged: Vec<LineEdit> = Vec::new();
    let mut used_remote: Vec<bool> = vec![false; remote_edits.len()];
    for e in &local_edits {
        merged.push(e.clone());
        if let Some(idx) = remote_edits
            .iter()
            .enumerate()
            .find(|(k, x)| !used_remote[*k] && same_edit(e, x))
            .map(|(k, _)| k)
        {
            used_remote[idx] = true;
        }
    }
    for (k, e) in remote_edits.iter().enumerate() {
        if !used_remote[k] {
            merged.push(e.clone());
        }
    }
    for a in 0..merged.len() {
        for c in (a + 1)..merged.len() {
            let x = &merged[a];
            let y = &merged[c];
            if x.start.max(y.start) < x.end.min(y.end) {
                return None;
            }
            if x.start == x.end && y.start == y.end && x.start == y.start {
                return None;
            }
        }
    }
    merged.sort_by(|x, y| {
        if x.start != y.start {
            return x.start.cmp(&y.start);
        }
        let xi = if x.start == x.end { 0 } else { 1 };
        let yi = if y.start == y.end { 0 } else { 1 };
        xi.cmp(&yi)
    });
    let mut out: Vec<String> = Vec::new();
    let mut cur = 0usize;
    for e in &merged {
        if e.start < cur {
            return None;
        }
        for k in cur..e.start {
            out.push(b[k].clone());
        }
        for line in &e.repl {
            out.push(line.clone());
        }
        cur = e.end;
    }
    for k in cur..b.len() {
        out.push(b[k].clone());
    }
    Some(out.join("\n"))
}