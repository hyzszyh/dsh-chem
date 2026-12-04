# 启动时的两个黑框：根因与修法

## 现象

每次启动 DSH，右侧化学面板还没出现，先弹两个黑色终端窗口。标题是
`...\chem-draw-tool\engines\<engine>\Scripts\python.exe` 的完整路径，关掉之后
图片识别会从秒级掉到分钟级。

## 根因：`DETACHED_PROCESS` 不是「隐藏」

`engine/core/chemdraw_tool/v2/ocr.py` 的 `start_daemon()` 原来这样起常驻 reader：

```python
creation = 0x00000008 | 0x00000200  # DETACHED_PROCESS | NEW_PROCESS_GROUP
subprocess.Popen(argv, stdout=log, stderr=log, stdin=DEVNULL,
                 creationflags=creation, close_fds=True, cwd=...)
```

`DETACHED_PROCESS` 的语义是**不继承父控制台**，不是「隐藏窗口」。而
`python.exe` 是 console subsystem 程序（PE subsystem = 3），Windows 必须给它一个
控制台；既然不让它继承父进程那个，就只能**新建一个**——窗口于是出现。

启动链路：

1. 插件 `apply()` 里 `setTimeout(1500)` 后调 `call('ocr-warm')`（`lib/index.js`）；
2. `bin/chem.py` 的 `ocr-warm` 对 `decimer` 与 `molscribe` 各调一次 `start_daemon()`；
3. 两个 daemon 各新建一个控制台 → 两个黑框。

数量正好对上：`DAEMON_PORTS = {"decimer": 37390, "molscribe": 37391}`。

## 修法：根本不要控制台

`engines/<name>/Scripts/pythonw.exe` 与 `python.exe` 是同一个解释器，区别只在
PE subsystem：

| 可执行文件 | subsystem | 能不能有控制台 |
|---|---|---|
| `python.exe` | 3 (CUI) | 必须有；没有就分配一个 |
| `pythonw.exe` | 2 (GUI) | 不可能有 |

daemon 改用 `pythonw.exe` 启动（`_windowless()`），这是 PE 层面的保证，与父进程
有没有控制台无关。stdout/stderr 本来就重定向进 `.daemon-<name>.log`，`pythonw`
照样写得进去。

所有 subprocess 的窗口参数统一走 `_quiet()`：

```python
{"creationflags": 0x08000000 | 0x00000200,  # CREATE_NO_WINDOW | NEW_PROCESS_GROUP
 "startupinfo": info}                        # STARTF_USESHOWWINDOW + SW_HIDE
```

- `CREATE_NO_WINDOW` 是文档旗标；`SW_HIDE` 是兜底——受限令牌下
  `CREATE_NO_WINDOW` 会让子进程以 `STATUS_DLL_INIT_FAILED (0xC0000142)` 死掉，
  `SW_HIDE` 没这个副作用。两者同给是安全的：旗标优先。
- **`DETACHED_PROCESS` 永远不要出现在这里。**

`ocr_daemon.py` 里那行 `print(port)` 加了 try/except：走 `pythonw` 且启动方忘了
重定向时 `sys.stdout` 是 `None`，一次 `print` 就会让 daemon 在 `serve_forever()`
之前死掉——丢一行 ready 日志不能丢掉整个 reader。

## 验证（可复现）

```powershell
# 1. 记录现有控制台宿主，跑一次预热，对比有没有新增
$before = ((Get-Process conhost,OpenConsole -EA SilentlyContinue).Id | Sort-Object) -join ','
node --input-type=module -e "const {call}=await import('file:///C:/Users/<user>/.dsh/plugins/dsh-chem/lib/engine.js'); console.log(JSON.stringify(await call('ocr-warm',{},{timeoutMs:180000})));"
Start-Sleep 4
$after = ((Get-Process conhost,OpenConsole -EA SilentlyContinue).Id | Sort-Object) -join ','
"before=$before"; "after =$after"      # 必须完全一致

# 2. 两个 reader 必须真的起来
(Invoke-RestMethod http://127.0.0.1:37390/health).loaded   # True
(Invoke-RestMethod http://127.0.0.1:37391/health).loaded   # True
```

实测：控制台宿主前后 7 个 PID 完全一致，`WindowsTerminal` 进程为 none，两个
reader 均 `loaded=True`。修复前是两个 `OpenConsole` 在启动同一秒新建、
`WindowsTerminal` 窗口标题为 venv 的 `python.exe` 路径。

## 三条不变量

1. 任何 `subprocess` 调用都带 `_quiet()`，不接受默认参数。
2. `detached=` / `DETACHED_PROCESS` 只能出现在「用户明确要看的可见窗口」上，
   且此时不能再指望 `windowsHide`。
3. 新增引擎或常驻服务，用 `_windowless(python)` 取解释器路径，不要直接用
   `spec["python"]`。

`lib/sidebar-bridge.js` 的 `cmd /c start` 分支同理：`detached: true` 会抵消
`windowsHide: true`，已去掉。
