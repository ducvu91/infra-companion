# Sơ đồ hạ tầng (Infrastructure Map)

Một tab vẽ toàn bộ hạ tầng thành sơ đồ: host nào đang chạy, service nào nối tới service nào, và
**khi một máy (thường là DB) hỏng thì những service nào bị ảnh hưởng**.

Tài liệu này là kế hoạch + ghi chú thiết kế. Trạng thái từng đợt ở cuối file.

## 1. Nguồn dữ liệu

| Dữ liệu | Có ở đâu | Dùng cho sơ đồ |
|---|---|---|
| Host, nhóm, chuỗi jump | vault (`HostDto.jumpChain`, `GroupDto`) | Node + đường SSH |
| CPU/RAM/disk, mạng vào/ra, service đang chạy | Monitoring (3 giây/lần) | Màu trạng thái, số trên node |
| Máy còn mở cổng SSH không | Uptime watcher (60 giây/lần, nếu bật) | Trạng thái host chưa bật Monitoring |
| Tunnel, cụm replication, URL đang theo dõi | vault / `http-checks.json` | Đường "đã khai báo" |
| **Kết nối TCP đang mở** | **mới:** quét bằng `ss` | Quan hệ phụ thuộc giữa các service |

## 2. Tự phát hiện kết nối (không cài gì lên server)

Lệnh chỉ-đọc chạy qua đúng đường SSH của host (`CONN_SCAN_COMMAND` ở
`packages/core/src/infraMap/connScan.ts`):

- `hostname -I`: các IP của máy, để ghép IP bên kia của kết nối về đúng host.
- `ss -tanp` (không có `ss` thì `netstat -tan`): cổng đang nghe + kết nối đang mở.
  Bỏ `TIME-WAIT` ngay trên server.
- Kết nối **vào cổng 80/443** bị lọc khỏi danh sách chính ngay trên server (máy web bận có hàng
  nghìn dòng), thay bằng bảng gộp "bao nhiêu kết nối từ mỗi IP", tối đa 60 IP, cộng một con số tổng.

Từ đó:

- Cổng bên mình đang nghe → kết nối **vào**; ngược lại là kết nối **ra** tới `IP:cổng` bên kia.
- IP bên kia khớp IP của host đã lưu → cạnh `web-01 → app-03:3306` = *web-01 phụ thuộc MySQL trên app-03*.
- Nối tới `127.0.0.1` hay IP của chính máy → phụ thuộc **trong máy** (Tomcat → MySQL cục bộ), hiện trong panel chi tiết.
- IP nội bộ lạ → node "máy chưa có trong danh sách" + nút *Thêm làm host*.
- IP public nối vào → gộp thành node **Internet / client**; IP public mình nối ra → gộp theo cổng thành node **dịch vụ bên ngoài**.
- Tên service: lấy tên tiến trình nếu `ss -p` đọc được (tiến trình cùng user SSH, hoặc khi vào bằng root), không thì **đoán theo cổng** (ghi rõ trên giao diện).

Những điều đã tính trước:

- Bỏ cổng 22: chính phiên SSH của app sẽ hiện thành cạnh.
- Không dùng `awk`, `$`, `$(...)`, heredoc: host có login script bóc mất. Chỉ `grep`/`tr`/`cut`/`rev`/`sort`/`uniq`/`head`.
- `ss` đời cũ (CentOS 7) không có `-H`: parser tự bỏ dòng tiêu đề; đọc được cả địa chỉ `[::ffff:10.20.30.40]:3306` và `::ffff:10.20.30.40:3306`.
- IP trùng giữa nhiều host (bridge Docker `172.17.0.1` có ở mọi máy chạy Docker) **không dùng để ghép**.
- Với host vào bằng login script, `HostDto.hostname` là địa chỉ của gate chứ không phải máy đích → chỉ tin IP do chính máy báo (`hostname -I`).
- **Không quét mạng** (nmap, ping cả dải): dễ làm IDS báo động. Chỉ phát hiện thụ động.

## 3. Điểm chính: ảnh hưởng dây chuyền

`impactOf(graph, nodeHỏng[])` (hàm thuần ở `packages/shared/src/infraMap.ts`) đi ngược các cạnh
phụ thuộc (kết nối thấy được, đường tự vẽ, URL → host, slave → master), bắc cầu, chịu được vòng.

- **Tự động**: host mất Monitoring (hoặc watcher báo không vào được cổng SSH) → tô đỏ, các node phụ thuộc viền cam.
- **Bấm tay**: "Giả sử node này hỏng" để xem trước khi bảo trì/reboot.

Đường SSH (jump) và tunnel **không** tính vào ảnh hưởng: đó là đường của người quản trị, không phải đường của service.

## 4. Giao diện

Tab riêng `infra-map`, mục Monitoring/fleet trong catalog công cụ.

- Thanh trên: chọn nhóm, bật/tắt loại đường, Quét + giờ quét, tự quét lại, Sắp xếp lại, Thêm node.
- Khung giữa: React Flow (`@xyflow/react`, MIT) — kéo, zoom, kéo node (nhớ vị trí), kéo từ chấm nối để vẽ đường phụ thuộc tay.
- Panel phải: chi tiết node (số liệu trực tiếp, service, vào/ra, phụ thuộc vào ai / ai phụ thuộc mình, nút Giả sử hỏng).
- Bố cục tự động theo tầng (hàm thuần `layoutInfraMap`): ai gọi đứng trên, ai bị gọi đứng dưới; master trên slave; máy chưa thấy kết nối xếp lưới riêng bên dưới. Tầng quá 10 node gập thành nhiều hàng, hàng lẻ lệch nửa ô để đường đi thẳng xuống lọt qua khe.
- Đường nằm DƯỚI node (z-index 0; React Flow đặt đường z>0 lên trên node → đè chữ). Đích nằm trên nguồn thì nối đỉnh nguồn → đáy đích, cùng hàng thì nối hai bên (`routeEdge`). Thu nhỏ dưới 0,55 thì ẩn nhãn trên đường bằng một class CSS.

| Kiểu đường | Nghĩa |
|---|---|
| Liền | Kết nối đang có thật (`ss`), dày theo số kết nối |
| Gạch | Khai báo: replication, URL → host |
| Mờ, gạch thưa | Đường SSH (jump) / tunnel |
| Chấm | Bạn tự vẽ |
| Đỏ / cam | Đầu kia đang hỏng / `SYN-SENT`, `CLOSE-WAIT` (chảy 4 giây lúc vừa xảy ra) |

Node tự thêm (LB, CDN, WAF, API ngoài) cho những thứ không SSH vào được; vẫn tính vào ảnh hưởng.

Không làm: service K8s, RPS/băng thông Cloudflare (cần API Cloudflare), số incident.

## 5. Cam kết hiệu năng

1. Tab không hiện → không vẽ, không cập nhật, không tự quét.
2. Hiệu ứng chảy chỉ chạy **4 giây** khi tập đường cần chú ý đổi (máy vừa hỏng, bấm Giả sử hỏng,
   chọn node, quay lại tab), rồi đứng yên; vùng ảnh hưởng vẫn nổi nhờ màu + nét đậm. Lý do (đã đo):
   animation `stroke-dashoffset` không lên GPU được, **chỉ 5 đường chảy liên tục đã tốn ~1% CPU
   renderer + ~8,5% CPU tiến trình GPU**; đổi sang `steps(4)` cũng không giảm (Chromium vẫn chạy đủ
   khung hình khi còn animation). Quá 30 đường cần chảy thì không chảy. Tôn trọng "giảm chuyển động".
3. Không vẽ lại cả sơ đồ mỗi 3 giây: node tự đọc số đo của host mình, tối đa 5 giây/lần; đồ thị chỉ
   dựng lại khi **mức** trạng thái đổi; bố cục chỉ tính khi đồ thị đổi.
4. Không giữ output thô của `ss`: parse xong chỉ giữ bảng đã gộp. Trần output 1,5 MB/host, trần 4000 dòng.
5. Phía server: một host không quét chồng hai lượt; timeout 30 giây; tối đa 4 host cùng lúc;
   tự quét lại 2 phút/lần chỉ khi tab đang hiện.
6. Mặc định hiện một nhóm, không vẽ cả fleet.

### Số đo (harness, 2026-12-14)

`apps/desktop/_harness/infraMap/infraMap.cjs perf` (gitignore): 100 host / 210 đường dữ liệu giả, 100 host
gửi số đo 3 giây/lần, cửa sổ 1600×900, `backgroundThrottling: false`, mỗi ca 10 giây. CPU là % của
MỘT nhân, RAM là working set của renderer.

| Ca | CPU renderer | CPU tiến trình GPU | RAM |
|---|---|---|---|
| Đối chứng: chưa mở sơ đồ | 0% | 0% | 83 MB |
| Tab sơ đồ đang ẩn | 0% | 0% | ~104 MB |
| Mở tab, đứng yên | 0,1% | 0,2% | ~134 MB |
| Zoom liên tục (cuộn chuột 60 lần/giây) | ~4% | ~8% | ~255 MB |
| Zoom xong, đứng yên 5 giây | 0,1% | 0,2% | ~250 MB |
| Zoom xong, đứng yên 40 giây | 0,1% | 0,4% | ~153 MB (JS heap 43 → 15 MB) |
| Máy hỏng nhỏ (5 đường), 10 giây đầu (có 4 giây chảy) | 0,2% | 1,2% | ~142 MB |
| Máy hỏng nhỏ, từ giây 15 | 0,1% | 0,2% | ~151 MB |
| Máy hỏng lớn (quá 30 đường, không chảy) | 0,1% | 0,3% | ~135 MB |

So với ước lượng trước khi làm: CPU khi đứng yên ≈ 0 đúng như ước; RAM khi mở tab +50 MB với 100 host
(ước +20–40 MB) — hơi cao hơn; RAM lúc zoom là tạm thời, tự trả lại sau khoảng nửa phút.

## 6. File

- `packages/shared/src/infraMap.ts` — DTO, dựng đồ thị, `impactOf`, bố cục, trạng thái (renderer dùng được).
- `packages/core/src/infraMap/connScan.ts` — lệnh quét + parser.
- `packages/core/src/infraMap/InfraMapStore.ts` — lưu lần quét gần nhất + cấu hình sơ đồ (`infra-map.json` ở userData).
- `apps/desktop/src/main/ipc/infraMap.ts` — quét có giới hạn song song, lưu, đọc/ghi cấu hình.
- `apps/desktop/src/renderer/src/components/infraMap/` — tab, canvas, node, panel.

Cấu hình sơ đồ (vị trí, node/đường tự vẽ) lưu ở userData, **chưa đồng bộ** giữa các máy.

## 7. Trạng thái

| Đợt | Nội dung | Trạng thái |
|---|---|---|
| 1 | Sơ đồ từ dữ liệu sẵn có + trạng thái + panel + kéo/zoom/nhớ vị trí + đường tự vẽ + ảnh hưởng | xong (v0.11.0), CHƯA test GUI app thật |
| 2 | Quét `ss` + đoán service + gợi ý máy lạ / cổng mới | xong (v0.11.0), CHƯA quét server thật |
| 3 | Cạnh biến mất (so lịch sử), `SYN-SENT`/`CLOSE-WAIT` thành cảnh báo + thông báo khay, quét nền ghép vào Monitoring | chưa |
| 4 | Byte theo cạnh (`ss -ti`), quét root, công cụ `impact_of` cho AI/MCP (bỏ địa chỉ), xuất ảnh | chưa |
