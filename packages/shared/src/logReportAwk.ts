/**
 * Chương trình awk của trang Phân tích log — chạy NGAY TRÊN SERVER, trả về số đã cộng sẵn.
 *
 * Tách riêng khỏi `logReport.ts` vì đây là mã awk, không phải TypeScript: sửa ở đây thì chạy lại
 * test "chạy awk thật" trong `packages/core/src/logReport/logReport.test.ts`.
 *
 * Luật viết (server có thể là gawk, mawk của Debian/Ubuntu hoặc busybox):
 *  - chỉ POSIX awk: không `mktime`/`systime`/`asort`/`gensub`/`length(mảng)`, regex không dùng `{n,m}`;
 *  - số lớn in bằng `%.0f` — mawk cũ in `%d` tràn ở 2^31 (băng thông tính bằng byte vượt rất nhanh);
 *  - mọi thứ chạy trong `BEGIN` và đọc dòng bằng `getline biến`: không có `$1`… nên không dính
 *    luật "không `$` qua login script" ngay cả trước khi mã hoá base64;
 *  - không có dấu backtick và không có chuỗi `${` (khối dưới là String.raw).
 *
 * Nhiều NGUỒN một lần chạy: biến `paths` là các đường dẫn nối bằng `|`, nguồn thứ i (đếm từ 0) là
 * một file gốc HOẶC một mẫu có `*` (họ file theo ngày của Tomcat: `localhost_access_log.*.txt`).
 * Mỗi nguồn kéo theo các bản xoay vòng của nó (`p.*`, `p-*`). Một file chỉ đọc một lần dù khớp
 * nhiều nguồn. Số theo từng nguồn in ở bản ghi `SR` để UI làm bảng "Theo file".
 */

/** Phần chung: khung thời gian (`date -d`), tìm file theo từng nguồn, mở file nén, chọn top-K. */
export const LOG_AWK_COMMON = String.raw`# ---- common: window + file discovery (shared by access / error programs) ----
function sh1(cmd,   r) { r = ""; cmd | getline r; close(cmd); return r }
function cnt(a,   k, n) { n = 0; for (k in a) n++; return n }
function clean(s) { if (index(s, "\t")) gsub(/\t/, " ", s); return s }
function dec(f) {
  if (f ~ /\.gz$/) return "gzip -dc"
  if (f ~ /\.bz2$/) return "bzip2 -dc"
  if (f ~ /\.xz$/) return "xz -dc"
  if (f ~ /\.zst$/) return "zstd -dc"
  return "cat"
}
function addsrc(s, si) { return (index("," s ",", "," si ",") > 0) ? s : (s == "" ? si "" : s "," si) }
function addfile(nm, si, sz) {
  if (nm == "" || index(nm, "'") || (nm in SEEN) || nf >= 200) return
  SEEN[nm] = 1; FILES[++nf] = nm; FSRC[nf] = si; FSZ[nf] = sz; PLB += sz
}
function qglob(p,   q) { q = "'" p "'"; gsub(/\*/, "'*'", q); return q }
function lscmd(q) { return "ls -lLd --time-style=+%Y%m%d%H%M%S -- " q " " q ".* " q "-* 2>/dev/null" }
# one line of ls -lLd -> file name ("" when not a regular file); size / time go to LSZ / LDT, LDIR = 1 for a directory
function lsparse(l,   a, n, j, nm) {
  LDIR = 0
  n = split(l, a, " ")
  if (n < 7 || a[6] !~ /^[0-9]+$/ || length(a[6]) != 14) return ""
  if (substr(a[1], 1, 1) == "d") { LDIR = 1; return "" }
  nm = a[7]
  for (j = 8; j <= n; j++) nm = nm " " a[j]
  LSZ = a[5] + 0; LDT = a[6]
  return nm
}
function setup(   i, mm, q, cmd, l, nm, si, found, old, dirs, xp, nx) {
  split("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec", mm, " ")
  for (i = 1; i <= 12; i++) MON[mm[i]] = sprintf("%02d", i)
  for (i = 0; i < 60; i++) BM[sprintf("%02d", i)] = (step >= 60) ? "00" : sprintf("%02d", int(i / step) * step)
  if (now == "") {
    now = sh1("date +%Y%m%d%H%M%S")
    from = sh1("date -d '-" hours " hours' +%Y%m%d%H%M%S")
    pfrom = sh1("date -d '-" (hours * 2) " hours' +%Y%m%d%H%M%S")
  }
  if (length(now) != 14 || length(from) != 14 || length(pfrom) != 14) { print "E\tdate"; return 0 }
  YEAR = substr(now, 1, 4)
  printf "H\t%s\t%s\t%s\t%d\n", now, from, pfrom, step
  NS = split(paths, SRCP, "|")
  nf = 0; total = 0; PLB = 0
  for (si = 0; si < NS; si++) {
    q = qglob(SRCP[si + 1])
    found = 0; old = 0; dirs = 0
    cmd = lscmd(q)
    while ((cmd | getline l) > 0) {
      nm = lsparse(l)
      if (LDIR) dirs++
      if (nm == "") continue
      found++
      if (LDT < pfrom) { old++; continue }
      addfile(nm, si, LSZ)
    }
    close(cmd)
    # ls without --time-style (busybox): names only, -p marks directories with a trailing /
    if (found == 0 && dirs == 0) {
      cmd = "ls -1dp -- " q " " q ".* " q "-* 2>/dev/null"
      while ((cmd | getline l) > 0) { if (l ~ /\/$/) { dirs++; continue } found++; addfile(l, si, 0) }
      close(cmd)
    }
    total += found
    printf "SF\t%d\t%s\t%.0f\t%.0f\t%.0f\n", si, clean(SRCP[si + 1]), found, old, dirs
  }
  # sizes of the OTHER kind's files (access + error run one after the other): the UI shows one progress bar
  OXF = 0; OXB = 0
  nx = (xpaths == "") ? 0 : split(xpaths, xp, "|")
  for (i = 1; i <= nx; i++) {
    cmd = lscmd(qglob(xp[i]))
    while ((cmd | getline l) > 0) {
      nm = lsparse(l)
      if (nm == "" || LDT < pfrom || (nm in OSEEN)) continue
      OSEEN[nm] = 1; OXF++; OXB += LSZ
    }
    close(cmd)
  }
  printf "PL\t%.0f\t%.0f\t%.0f\t%.0f\n", nf, PLB, OXF, OXB > "/dev/stderr"
  if (total == 0) { print "E\tnofile"; return 0 }
  return 1
}
function opencmd(f, si,   t) {
  if ((getline t < f) < 0) { printf "F\t%s\t-1\t0\t%d\n", clean(f), si; return "" }
  close(f)
  return dec(f) " < '" f "' 2>/dev/null"
}
function topk(arr, K, tag,   k, c, i, j, n, tk, tc) {
  n = 0
  for (k in arr) {
    c = arr[k] + 0
    if (c <= 0) continue
    if (n == K && c <= tc[n]) continue
    if (n < K) n++
    for (j = n; j > 1 && tc[j - 1] < c; j--) { tc[j] = tc[j - 1]; tk[j] = tk[j - 1] }
    tc[j] = c; tk[j] = k
  }
  for (i = 1; i <= n; i++) emit(tag, tk[i], tc[i])
}
`

/**
 * Access log: Apache combined / vhost_combined, Nginx combined, và Tomcat AccessLogValve
 * (`common` — không có Referer/User-Agent: dòng như vậy tính vào `NOUAF`, KHÔNG tính là "UA rỗng").
 * Khoá đường dẫn là `<nguồn> <path>`: `/` của site chính và `/` của API là hai dòng khác nhau.
 */
export const LOG_AWK_ACCESS = String.raw`# ---- access log: one pass, aggregates only ----
function emit(tag, k, c) {
  if (tag == "TI") printf "TI\t%s\t%.0f\t%.0f\t%.0f\t%.0f\n", k, c, I4[k], I5[k], I404[k]
  else if (tag == "TN") printf "TN\t%s\t%.0f\t%.0f\n", k, c, N24U[k]
  else if (tag == "TP") printf "TP\t%s\t%.0f\t%.0f\t%.0f\n", k, c, P4[k], P5[k]
  else if (tag == "TE") printf "TE\t%s\t%.0f\t%.0f\n", k, c, P[k]
  else if (tag == "TU") printf "TU\t%s\t%.0f\t%d\n", k, c, UB[k]
  else if (tag == "TS") printf "TS\t%s\t%.0f\t%.0f\t%s\n", k, c, S2[k], SK[k]
  else if (tag == "TL") printf "TL\t%s\t%.0f\t%.0f\n", k, c, LGF[k]
  else printf "%s\t%s\t%.0f\n", tag, k, c
}
function scan(f, si,   cmd, l, n, used, b, ts, k, nq, q, pre, np, pp, xf, x, ip, st, s, by, rq, m, u, c, bk, qm, pth, ua, lu, uk, isbot, lurl, sk, p24, v6, pk) {
  cmd = opencmd(f, si)
  if (cmd == "") return
  n = 0; used = 0
  while ((cmd | getline l) > 0) {
    n++; LINES++
    FRB += length(l) + 1
    if (LINES % 100000 == 0) printf "P\t%.0f\t%.0f\t%.0f\n", LINES, FRB, RDB + FRB > "/dev/stderr"
    b = index(l, " [")
    if (b == 0) { BAD++; continue }
    ts = substr(l, b + 2, 20)
    k = substr(ts, 8, 4) MON[substr(ts, 4, 3)] substr(ts, 1, 2) substr(ts, 13, 2) substr(ts, 16, 2) substr(ts, 19, 2)
    if (length(k) != 14) { BAD++; continue }
    if (k < pfrom || k > now) continue
    nq = split(l, q, "\"")
    if (nq < 3) { BAD++; continue }
    split(q[3], st, " ")
    s = st[1]
    if (s !~ /^[1-5][0-9][0-9]$/) { BAD++; continue }
    by = st[2] + 0
    pre = substr(l, 1, b - 1)
    np = split(pre, pp, " ")
    ip = (np >= 3) ? pp[np - 2] : pp[1]
    if (nq >= 9 && q[8] != "-" && q[8] ~ /^[0-9a-fA-F.:, ]+$/) {
      split(q[8], xf, ","); x = xf[1]; gsub(/ /, "", x)
      if (x != "") ip = x
    }
    c = substr(s, 1, 1)
    used++
    if (k < from) {
      PT++; PB += by; PI[ip] = 1
      if (c == "4") PC4++; else if (c == "5") { PC5++; SP5[si]++ }
      SPT[si]++
      continue
    }
    T++; TB += by; SC[s]++
    ST[si]++; STB[si] += by
    MIN[substr(k, 1, 12)]++
    bk = substr(k, 1, 10) BM[substr(k, 11, 2)]
    B[bk]++
    if (!(ip in I)) {
      if (index(ip, ":")) { split(ip, v6, ":"); p24 = v6[1] ":" v6[2] ":" v6[3] ":" v6[4] "::/64" }
      else { p24 = ip; sub(/\.[0-9]+$/, ".0/24", p24) }
      NET[ip] = p24; N24U[p24]++
    }
    I[ip]++; N24[NET[ip]]++
    if (c == "4") { B4[bk]++; T4++; ST4[si]++; I4[ip]++; if (s == "404") I404[ip]++ }
    else if (c == "5") { B5[bk]++; T5++; ST5[si]++; I5[ip]++ }
    split(q[2], rq, " ")
    m = rq[1]; u = rq[2]
    if (length(m) > 10 || m !~ /^[A-Z]+$/) m = "(other)"
    MT[m]++
    qm = index(u, "?")
    pth = qm ? substr(u, 1, qm - 1) : u
    if (length(pth) > 120) pth = substr(pth, 1, 120)
    pth = clean(pth)
    if (pth ~ /\.(css|js|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|eot|otf|map|mp4|webm)$/) STATIC++
    pk = si " " pth
    if (!(pk in P)) { if (NP >= 20000) pk = si " (other)"; else NP++ }
    P[pk]++
    if (c == "4") P4[pk]++; else if (c == "5") P5[pk]++
    if (nq >= 7) {
      ua = q[6]
      if (ua == "" || ua == "-") NOUA++
      lu = tolower(ua)
      isbot = (lu ~ /bot|crawl|spider|slurp|curl|wget|python|go-http|java\/|okhttp|httpclient|headless|scrapy|libwww|axios|node-fetch|guzzle|php\/|facebookexternalhit|semrush|ahrefs|mj12|petal|bytespider|dataforseo/) ? 1 : 0
      if (isbot) BOT++
      uk = clean(substr(ua, 1, 160))
      if (!(uk in U)) { if (NU >= 5000) uk = "(other)"; else NU++ }
      U[uk]++; UB[uk] = isbot
    } else NOUAF++
    lurl = tolower(u)
    sk = ""
    if (lurl ~ /\/\.env|\/\.git\/|\/\.svn\/|\/\.aws|\/\.ssh|\/\.htpasswd|\/\.ds_store|\.(sql|bak|old|orig|swp|save|tar|tgz|zip|7z)(\?|$)|\/etc\/passwd|\.\.\/|%2e%2e|\/phpinfo|wp-config|\/web-inf\//) sk = "secret"
    else if (lurl ~ /\/wp-admin|\/wp-login|\/wp-includes|\/wp-content\/plugins|xmlrpc\.php|phpmyadmin|\/pma\/|\/adminer|\/cgi-bin\/|\/vendor\/phpunit|\/actuator|\/server-status|\/boaform|\/hnap1|\/shell|\/solr\/|\/console\/|\/manager\/html|\/manager\/text|\/host-manager|\/jmx-console|\/invoker\/|union(%20|\+| )+select|<script|%3cscript|\/eval-stdin/) sk = "probe"
    if (sk != "") {
      SN++; SI[ip]++
      x = clean(substr(u, 1, 140))
      if (!(x in SS)) { if (NSS >= 2000) x = "(other)"; else NSS++ }
      SS[x]++; SK[x] = sk
      if (c == "2") { S2[x]++; if (sk == "secret") SN2++ }
    }
    if (m == "POST" && lurl ~ /login|signin|sign_in|sign-in|logon|\/auth|wp-login|xmlrpc|\/session|j_security_check/) {
      LGN++; LG[ip]++
      if (s == "401" || s == "403" || s == "429") LGF[ip]++
    }
  }
  close(cmd)
  SL[si] += n
  printf "F\t%s\t%.0f\t%.0f\t%d\n", clean(f), n, used, si
}
BEGIN {
  if (!setup()) exit 0
  for (fi = 1; fi <= nf; fi++) {
    printf "PF\t%d\t%.0f\t%.0f\t%d\t%s\n", fi, DONEB, FSZ[fi], (dec(FILES[fi]) != "cat"), clean(FILES[fi]) > "/dev/stderr"
    FRB = 0
    scan(FILES[fi], FSRC[fi])
    DONEB += FSZ[fi]; RDB += FRB
  }
  printf "PF\t%d\t%.0f\t0\t0\t-\n", nf + 1, DONEB > "/dev/stderr"
  printf "S\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\n", T, TB, cnt(I), T4, T5, BAD, STATIC, BOT, NOUA, NOUAF
  printf "SX\t%.0f\t%.0f\t%.0f\t%.0f\n", LINES, SN, SN2, LGN
  printf "PV\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\n", PT, PC4, PC5, PB, cnt(PI)
  for (si = 0; si < NS; si++) printf "SR\t%d\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\n", si, ST[si], ST4[si], ST5[si], STB[si], SPT[si], SP5[si], SL[si]
  pk = 0; pkk = ""
  for (x in MIN) if (MIN[x] > pk) { pk = MIN[x]; pkk = x }
  if (pk > 0) printf "PK\t%s\t%.0f\n", pkk, pk
  for (x in B) printf "B\t%s\t%.0f\t%.0f\t%.0f\n", x, B[x], B4[x], B5[x]
  for (x in SC) printf "C\t%s\t%.0f\n", x, SC[x]
  for (x in MT) printf "M\t%s\t%.0f\n", x, MT[x]
  topk(I, 25, "TI"); topk(N24, 12, "TN"); topk(P, 25, "TP"); topk(P5, 15, "TE"); topk(U, 15, "TU")
  topk(SS, 20, "TS"); topk(SI, 12, "TSI"); topk(LG, 12, "TL"); topk(I404, 12, "T4")
  print "END"
  exit 0
}
`

/**
 * Error log: Apache 2.2/2.4, Nginx, PHP, PHP-FPM, syslog, và log Java — Tomcat OneLineFormatter
 * (`16-Dec-2026 06:11:00.123 SEVERE [main] …`), JUL kiểu cũ hai dòng (`Dec 16, 2026 6:11:00 AM
 * lớp phương_thức` rồi `SEVERE: thông điệp`), log4j/logback (`2026-12-16 06:11:00,123 ERROR …`).
 * Dòng không có giờ là dòng nối (stack trace); dòng nối mở đầu bằng tên lớp exception thì đếm
 * vào bảng exception (`TX`) theo giờ của sự kiện đứng trước nó.
 */
export const LOG_AWK_ERROR = String.raw`# ---- error log: timestamps of several formats, signatures, levels, java exceptions ----
function tskey(l,   c1, a, d, t, h) {
  c1 = substr(l, 1, 1)
  if (c1 == "[") {
    if (substr(l, 5, 1) == " ") {
      split(substr(l, 2, 40), a, " ")
      return substr(a[5], 1, 4) MON[a[2]] sprintf("%02d", a[3]) substr(a[4], 1, 2) substr(a[4], 4, 2) substr(a[4], 7, 2)
    }
    if (substr(l, 4, 1) == "-" && substr(l, 8, 1) == "-")
      return substr(l, 9, 4) MON[substr(l, 5, 3)] substr(l, 2, 2) substr(l, 14, 2) substr(l, 17, 2) substr(l, 20, 2)
    return ""
  }
  if (l ~ /^[0-9][0-9][0-9][0-9][\/-][0-9][0-9][\/-][0-9][0-9][ T][0-9][0-9]:[0-9][0-9]:[0-9][0-9]/)
    return substr(l, 1, 4) substr(l, 6, 2) substr(l, 9, 2) substr(l, 12, 2) substr(l, 15, 2) substr(l, 18, 2)
  if (l ~ /^[0-9][0-9]-[A-Z][a-z][a-z]-[0-9][0-9][0-9][0-9] [0-9][0-9]:/)
    return substr(l, 8, 4) MON[substr(l, 4, 3)] substr(l, 1, 2) substr(l, 13, 2) substr(l, 16, 2) substr(l, 19, 2)
  if (l ~ /^[A-Z][a-z][a-z] [0-9][0-9]?, [0-9][0-9][0-9][0-9] [0-9][0-9]?:[0-9][0-9]:[0-9][0-9] [AP]M/) {
    split(l, a, " ")
    d = a[2]; sub(/,/, "", d)
    split(a[4], t, ":"); h = t[1] + 0
    if (a[5] == "PM" && h < 12) h += 12
    if (a[5] == "AM" && h == 12) h = 0
    JUL = 1
    return a[3] MON[a[1]] sprintf("%02d", d) sprintf("%02d", h) t[2] t[3]
  }
  if (l ~ /^[A-Z][a-z][a-z] [ 0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9] /) {
    d = substr(l, 5, 2); sub(/ /, "0", d)
    return YEAR MON[substr(l, 1, 3)] d substr(l, 8, 2) substr(l, 11, 2) substr(l, 14, 2)
  }
  return ""
}
function level(l,   s) {
  s = tolower(substr(l, 1, 240))
  if (s ~ /segmentation fault|exit signal|fatal|:emerg\]|:alert\]|:crit\]|\[emerg\]|\[alert\]|\[crit\]|panic|out of memory|outofmemoryerror|stackoverflowerror|oom-killer/) return "crit"
  if (s ~ /:error\]|\[error\]|\[err\]|^error[ :]| error[ :]|^severe| severe |exception/) return "error"
  if (s ~ /:warn\]|\[warn\]|warning|^warn | warn /) return "warn"
  return "info"
}
function message(l,   m, e) {
  m = l
  if (substr(m, 1, 1) != "[") {
    sub(/^[0-9][0-9][0-9][0-9][\/-][0-9][0-9][\/-][0-9][0-9][ T][0-9:.,]+(Z|[+-][0-9:]+)? */, "", m)
    sub(/^[0-9][0-9]-[A-Za-z][a-z][a-z]-[0-9][0-9][0-9][0-9] [0-9:.]+ */, "", m)
    sub(/^[A-Z][a-z][a-z] [ 0-9][0-9] [0-9:]+ [^ ]+ /, "", m)
    sub(/^(SEVERE|WARNING|INFO|FINE|ERROR|WARN|DEBUG|FATAL|NOTICE|CRITICAL):? +/, "", m)
  }
  while (substr(m, 1, 1) == "[" && (e = index(m, "]")) > 0) { m = substr(m, e + 1); sub(/^ +/, "", m) }
  sub(/^[0-9]+#[0-9]+: (\*[0-9]+ )?/, "", m)
  e = index(m, ", client: "); if (e) m = substr(m, 1, e - 1)
  return m
}
function norm(m) {
  gsub(/0x[0-9a-fA-F]+/, "0x?", m)
  gsub(/[0-9]+/, "#", m)
  if (length(m) > 180) m = substr(m, 1, 180)
  return clean(m)
}
function rank(v) { return v == "crit" ? 3 : v == "error" ? 2 : v == "warn" ? 1 : 0 }
function emit(tag, k, c) {
  if (tag == "TG") printf "TG\t%s\t%.0f\t%s\t%s\t%s\t%.0f\t%s\t%s\n", k, G[k], GLV[k], GF[k], GL[k], PG[k], GS[k], GX[k]
  else if (tag == "TX") printf "TX\t%s\t%.0f\t%.0f\t%s\t%s\t%s\n", k, X[k], PX[k], XL[k], XS[k], XE[k]
  else printf "%s\t%s\t%.0f\n", tag, k, c
}
function exc(l, si,   m, c) {
  if (LASTK == "") return
  m = l
  sub(/^Caused by: /, "", m)
  sub(/^Exception in thread "[^"]*" /, "", m)
  if (m !~ /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z0-9_$]+)+(Exception|Error|Throwable)(:|$| )/) return
  c = m; sub(/[: ].*$/, "", c)
  if (LASTK < from) { if ((c in PX) || NPX < 500) { if (!(c in PX)) NPX++; PX[c]++ } return }
  if (!(c in X)) { if (NX >= 500) return; NX++; XE[c] = clean(substr(l, 1, 300)) }
  X[c]++
  if (LASTK > XL[c]) XL[c] = LASTK
  XS[c] = addsrc(XS[c], si)
}
function scan(f, si,   cmd, l, n, used, k, lv, sig, bk, ci, pend, pk) {
  cmd = opencmd(f, si)
  if (cmd == "") return
  n = 0; used = 0; pend = 0; LASTK = ""
  while ((cmd | getline l) > 0) {
    n++; LINES++
    FRB += length(l) + 1
    if (LINES % 100000 == 0) printf "P\t%.0f\t%.0f\t%.0f\n", LINES, FRB, RDB + FRB > "/dev/stderr"
    JUL = 0
    k = tskey(l)
    if (JUL) { pk = k; pend = 1; continue }
    if (length(k) != 14) {
      if (pend) { k = pk; pend = 0 }
      else { CONT++; exc(l, si); continue }
    } else pend = 0
    if (k < pfrom || k > now) { LASTK = ""; continue }
    LASTK = k
    used++
    lv = level(l)
    sig = norm(message(l))
    if (k < from) {
      PE[lv]++
      if (lv == "crit" || lv == "error") SPE[si]++
      if ((sig in PG) || NPG < 5000) { if (!(sig in PG)) NPG++; PG[sig]++ }
      continue
    }
    E[lv]++; ET++
    SE[si]++
    if (lv == "crit") SEC[si]++; else if (lv == "error") SEE[si]++; else if (lv == "warn") SEW[si]++
    bk = substr(k, 1, 10) BM[substr(k, 11, 2)]
    EB[bk]++
    if (lv == "crit") EBC[bk]++; else if (lv == "error") EBE[bk]++; else if (lv == "warn") EBW[bk]++
    if (!(sig in G)) {
      if (NG >= 3000) sig = "(other)"
      else { NG++; GF[sig] = k; GX[sig] = clean(substr(l, 1, 400)); GLV[sig] = lv }
    }
    G[sig]++; if (k > GL[sig]) GL[sig] = k
    if (sig in GF) { if (k < GF[sig]) GF[sig] = k } else GF[sig] = k
    if (rank(lv) > rank(GLV[sig])) GLV[sig] = lv
    GS[sig] = addsrc(GS[sig], si)
    if (lv != "info") {
      if (lv == "crit") GC[sig]++
      ci = ""
      if (match(l, /\[client [0-9a-fA-F.:]+/)) { ci = substr(l, RSTART + 8, RLENGTH - 8); sub(/:[0-9]+$/, "", ci) }
      else if (match(l, /client: [0-9a-fA-F.:]+/)) ci = substr(l, RSTART + 8, RLENGTH - 8)
      if (ci != "") CI[ci]++
    }
  }
  close(cmd)
  SL[si] += n
  printf "F\t%s\t%.0f\t%.0f\t%d\n", clean(f), n, used, si
}
BEGIN {
  if (!setup()) exit 0
  for (fi = 1; fi <= nf; fi++) {
    printf "PF\t%d\t%.0f\t%.0f\t%d\t%s\n", fi, DONEB, FSZ[fi], (dec(FILES[fi]) != "cat"), clean(FILES[fi]) > "/dev/stderr"
    FRB = 0
    scan(FILES[fi], FSRC[fi])
    DONEB += FSZ[fi]; RDB += FRB
  }
  printf "PF\t%d\t%.0f\t0\t0\t-\n", nf + 1, DONEB > "/dev/stderr"
  printf "ES\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\n", ET, E["crit"], E["error"], E["warn"], E["info"], CONT, LINES
  printf "EP\t%.0f\t%.0f\t%.0f\t%.0f\n", PE["crit"], PE["error"], PE["warn"], PE["info"]
  for (si = 0; si < NS; si++) printf "SR\t%d\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\t%.0f\n", si, SE[si], SEC[si], SEE[si], SEW[si], SPE[si], SL[si]
  for (x in EB) printf "EB\t%s\t%.0f\t%.0f\t%.0f\t%.0f\n", x, EB[x], EBC[x], EBE[x], EBW[x]
  for (x in G) if (GLV[x] != "info") GNI[x] = G[x]
  for (x in G) if (!(x in PG) && GLV[x] != "info") GN[x] = G[x]
  topk(GNI, 40, "TG"); topk(GC, 15, "TG"); topk(GN, 15, "TG"); topk(G, 10, "TG")
  for (x in X) if (!(x in PX)) XN[x] = X[x]
  topk(X, 15, "TX"); topk(XN, 8, "TX")
  topk(CI, 10, "TC")
  print "END"
  exit 0
}
`
