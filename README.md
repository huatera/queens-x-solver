# Queens X Solver

《女王游戏 X》V1.20 的非官方求解器。输入游戏里看到的关卡名，就能查困难配装、离线跑一局，或比较同一副开局下两套策略的表现。默认命令只用玩家可见的信息做决定，每走一步都重新看牌。

[73 关配装表](docs/HARD.md) · [胜率与逐局数据](docs/RESULTS.md) · [实机与开发指南](docs/USAGE.md) · [一代 Queens Casino](https://github.com/huatera/queens-casino-solver) · [MIT](LICENSE)

## 先查战绩

**[下载二代困难模式实机战绩页](https://github.com/huatera/queens-x-solver/releases/download/v0.2.0/queens-x.html)**，双击保存的 HTML 即可离线查询，无需安装游戏或 Node.js。已下载源码的读者也可以直接打开 [docs/queens-x.html](docs/queens-x.html)。

输入 `Ex2-6`、关名或装备名，可查看每次尝试的结果和换入的装备。选择「有重试」可查看六个重试过的关卡。

命令行查询使用 Node.js 22 或更高版本，无需安装 npm 依赖。以下命令都在仓库根目录运行。查表和复算历史统计不需要游戏。

```powershell
node queens-x/visible.js --list
node results/stage.js Ex2-6
node results/stage.js 波卡托罗模式
node results/verify.js
```

第一条列出每关获胜时的装备。`stage.js` 按编号或中文名查看困难模式历史实机记录，包括每次尝试的装备、胜负、耗时和求解器资源占用。最后一条复算实机统计与 Ex2-6 离线配对结果。

困难 Ex4-6「北极光」的离线默认策略已加入可见断链救援规则。216 局配对测试中候选赢 200 局，缓存基线赢 190 局，没有基线胜局回退。样本仅覆盖这一关。完整规则和逐局记录见[北极光实验报告](docs/SYNCHRO-MEMO.md#北极光可见断链救援)与[配对数据](results/aurora-visible-guard-pairs.json)。传入 `--synchro-memo` 可运行缓存基线。

后续 320 局交叉种子复测中，候选赢 304 局，基线赢 300 局，含 3 次基线胜局回退。新的一批 64 个种子上候选 64/64 胜，基线 63/64 胜。详见[后续复测记录](docs/SYNCHRO-MEMO.md#后续种子与装备复测)和[逐局数据](results/aurora-cross-seed-followup.json)。

按公开牌型估算抽牌概率的实验，在 280 局中比已发布候选多赢 1 局，但新种子集胜局数持平，且增加扩展和 CPU 用时，因此仍留在实验目录。[报告与逐局数据](docs/SYNCHRO-MEMO.md#按公开牌型估算抽牌概率)。

维护战绩页时，运行 `node results/report.js` 从已发布的 JSON 更新 HTML 内的逐局记录，再用 `node results/verify.js` 核对两处数据是否一致。

## 先看一局

运行求解器需要自己的 Windows 版 Queens X V1.20。把示例路径换成安装目录里 `resources/app.asar` 的绝对路径。

```powershell
$env:QUEENS_X_ASAR = 'D:\Games\Queens X\resources\app.asar'
npm --prefix queens-x run extract
node queens-x/visible.js 4-1 --seed 1
```

首次准备只读安装包，并把匹配版本的规则脚本保存在本机。以后离线运行可直接从第三行开始。命令默认使用 [困难实机胜局的装备](docs/HARD.md)，不会启动游戏或购买物品。

例如 4-1「请遵守规则哦☆」会用 **透视眼镜·命、抽牌II、种子、方块**。本版在种子 1 上第 8 回合获胜，剩余 5 生命，共走 45 步，扩展 371 次。换关或换装时直接用界面名称。

```powershell
node queens-x/visible.js 5-3 --seed 1
node queens-x/visible.js Ex2-6 --seed 22970 --gear '透视眼镜·命,繁茂,压平,小型魔法'
```

## 测到了什么

| 测试 | 实际结果 | 怎样解读 |
|---|---|---|
| 困难模式实机 | 73 关共 80 局，67 关首局通过，合计重试 7 次 | 历史测试中途换过装备和策略，16 个固定教程另计 |
| [v0.2.0 困难关离线复跑](docs/V0.2.0-REPLAY.md) | 73 关 × 3 个种子，207/219 胜（94.52%） | 73 关都至少赢一次，63 关三个种子全胜 |
| [Ex4-6「北极光」可见策略](docs/SYNCHRO-MEMO.md#北极光可见断链救援) | 200/216 胜，对照 190/216 | 同关同装备配对，0 基线胜局回退 |
| Ex2-6 离线配对 | 繁茂 2,009/3,072 胜，烈焰加动态升级 2,332/3,072 胜 | 胜率 65.40% → 75.91%，仅限这个关卡和这批种子 |

烈焰方案多赢了 323 局，但也丢了 443 局基线胜局，仍留在实验目录。下方命令只跑三对。第一对能看到回退，第三对能看到转胜。

```powershell
npm --prefix queens-x run pairs -- 22970 3
```

## 选择入口

| 用途 | 入口 | 决策可用的信息 |
|---|---|---|
| 按游戏关名试打困难关 | [visible.js](queens-x/visible.js) | 当前手牌、桌面、界面提示和当前奖励菜单 |
| 对比繁茂与烈焰 | [Ex2-6 配对实验](queens-x/experiments/visible-coverage/ex2-6.js) | 同样的可见信息，另加当局已经执行的动作 |
| 在自己的游戏里试打 | [实机步骤](docs/USAGE.md#实机试打) | `--live` 使用可见信息，操作会产生游戏结算记录 |
| 浏览装备、跑离线搜索 | `npm --prefix queens-x run web` | 网页和 `cli.js` 搜索可使用完整模拟牌序 |
| 比较 Node 和 .NET 下的搜索 | [.NET 8 宿主](queens-x-dotnet/README.md) | 固定版本的 JavaScript 搜索，由 ClearScript V8 执行 |

仓库采用 [MIT 许可证](LICENSE)。许可范围涵盖本仓库的求解器和文档。游戏程序、原版规则脚本、素材与玩家存档均需自行提供或在本地生成，未随仓库发布。
