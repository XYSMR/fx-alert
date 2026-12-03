# 國旗圖示

幣別徽章用的國旗（新版面 `new_layout`），一個幣別一個檔案，檔名是幣別代碼。

- **來源**：[flag-icons](https://github.com/lipis/flag-icons) 7.6.0 的 `flags/1x1/`（方形版本）
- **授權**：MIT，授權全文在同一個資料夾的 `LICENSE`（必須跟著這些檔案一起散布）
- **取得方式**：`npm pack flag-icons@7.6.0`，tarball sha256 `99d6feb80562dcaa83700ef184094d7c7b6587cc216b3fab1546cb1643e611a9`
- **未修改**：檔案內容和原始檔完全相同，只改了檔名
- 歐元用歐盟旗（`eu.svg`）

| 幣別 | 原始檔 | 幣別 | 原始檔 |
|---|---|---|---|
| USD | us.svg | HKD | hk.svg |
| GBP | gb.svg | JPY | jp.svg |
| AUD | au.svg | CAD | ca.svg |
| SGD | sg.svg | CHF | ch.svg |
| THB | th.svg | NZD | nz.svg |
| EUR | eu.svg | KRW | kr.svg |
| MYR | my.svg | IDR | id.svg |
| PHP | ph.svg | MOP | mo.svg |
| VND | vn.svg | CNY | cn.svg |

新增幣別時：從同一版的 `flags/1x1/` 複製，並更新這張表；`site/tests/flags-assets.test.js` 會檢查每個幣別都有國旗、檔案裡沒有 script 或外部連結。
