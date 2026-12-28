# 使用与开发指南

以下命令在仓库根目录的 PowerShell 中执行。只想查装备可直接看 [困难模式配装表](HARD.md)。

## 准备本地规则

```powershell
$env:QUEENS_X_ASAR = 'D:\Games\Queens X\resources\app.asar'
npm --prefix queens-x run extract
npm --prefix queens-x run catalog
```

`QUEENS_X_ASAR` 指向自己安装的 Windows 版 Queens X V1.20（程序版本 1.2.0）。离线引擎使用 `queens-x/upstream/` 中的本地副本，实机连接还要在当前终端设置这个环境变量。安装包和存档都不会被提取命令改写。

如果提示找不到 renderer 或 SHA-256 不匹配，请检查所选安装包。当前只适配 [engine.js](../queens-x/engine.js) 中指定的版本。该版本的脚本哈希为 `8f2925ca09ca47a8fdd404bb2d0fb7c825a8a35acda1db5a1abb93252c461b21`。其他构建的规则、界面绑定和脚本位置可能不同。

## 用可见信息跑一局

```powershell
node queens-x/visible.js --list
node queens-x/visible.js 4-1 --seed 1
node queens-x/visible.js '超越光速' --seed 2
node queens-x/visible.js Ex2-6 --seed 3 --gear '透视眼镜·命,吸收,压平,小型魔法'
```

默认使用 [实机通关记录](../results/hard-games.json) 中该关获胜时的四件装备，以及仓库里同一版 [可见信息策略](../queens-x/experiments/visible-coverage/visible-policy.js)。历史胜局可能用过更早的策略版本。离线配置按基础生命 210 初始化，「透视眼镜·命」将开局生命设为 50。「透视眼镜·技」对应 210 生命的测试配置。要换装备，用 `--gear` 指定一副眼镜和三件不同的普通装备。

`WIN` 和 `LOSE` 由游戏引擎判定。`LIMIT` 表示已走 400 步，`EXPANSION_LIMIT` 表示下一步会超出整局 120,000 次扩展上限。`expanded` 统计尝试的可见手牌路径节点，`ms` 是整局模拟经过的毫秒数，`cpuMs` 是进程消耗的 CPU 毫秒数。模拟不推进依赖真实时间的关卡时钟，尤其要注意 Ex1 的计时机制。

**重复使用没有次数上限的装备仍有条件。** 例如「夺取」一次需要 10 MP，还要有可选目标。「小型魔法」一次需要 30 MP，「星尘」一次需要 40 MP。波卡托罗模式的 5-3 可先试「透视眼镜·命、种子、夺取、繁茂」。Ex2 的大魔法还受当局升级选项影响。

## 实机试打

实机入口适配 Windows 中文界面。它会在自己的游戏里换上已拥有的装备、选择已解锁关卡并操作一局。胜负由游戏正常保存。脚本在结算后核对菜单次数，退出对局后尝试恢复原配装。中途断开或仍在战斗中时，恢复步骤可能无法完成。

1. 设置 `QUEENS_X_ASAR`，让游戏使用本机调试端口。可以在准备好显示游戏的桌面上运行下方 `launch` 命令，游戏窗口会打开。已有匹配的调试实例可直接检查 `status`。端口默认是 `9223`，可用 `QUEENS_X_DEBUG_PORT` 指定。
2. 等游戏到达标题页或关卡菜单，检查 `status` 输出。这个工具不会创建或切换虚拟桌面。
3. 使用 `--live` 实际执行。每次命令最多开一局。离线的 `--seed` 不能传给实机。

```powershell
node queens-x/live.js launch
node queens-x/live.js status
node queens-x/visible.js 4-1 --live --series demo
```

同批次已经通关的关卡会跳过。明确失败后，用同一批次名和 `--retry` 再试一次。该批次所有关卡合计最多重试 8 次。也可以直接指定下一关。

```powershell
node queens-x/visible.js 4-1 --live --series demo --retry
node queens-x/visible.js 5-3 --live --series demo
```

实机脚本按记录时的公开配置检查生命、关卡、装备和动作回执。若「透视眼镜·技」下的实际生命与 210 不符，或缺少装备、菜单语言不符，请先核对条件。记录写在 `queens-x/data/hard-demo/`。`--series` 换名会新建独立批次。

## 搜索与信息边界

| 入口 | 信息与用途 |
|---|---|
| `visible.js` | 沿已知手牌搜索，在可见牌用尽时停止向后推演。抽牌后重读界面，每次只提交一个动作。波卡托罗可使用界面已显示的对手手牌。 |
| `live.js observe` | 读取当前战斗的公开快照。需要在对局里运行。 |
| `live.js fair-advise` | 另一套实验策略，从可能的牌池采样，在不支持的状态下可放弃建议。 |
| `cli.js solve`、网页、.NET | 用完整模拟状态搜索，可利用模拟牌序。适合离线解题、分析与固定预算对照。 |
| `live.js advise`、`step`、`auto` | 旧版全状态接口可以访问真实有序牌堆。上面的困难实机系列与 Ex2-6 配对均未使用这些命令。 |

离线 [check.js](../queens-x/experiments/visible-coverage/check.js) 在计算界面提示时只允许访问牌堆长度。推荐函数只接收公开观察和当前提示。实机 [bridge.js](../queens-x/bridge.js) 在提交前检查公开状态是否仍一致，再把手牌位置映射为游戏动作。执行层负责处理具体卡牌标识。

完整状态搜索以较小预算得到的方案为参照。[search.js](../queens-x/search.js) 和 [certify.js](../queens-x/certify.js) 用终局验证、后续搜索和失败回溯评估替代路线。网页会显示本机地址，浏览器内的持有标记取自 [示例清单](../queens-x/fixtures/example-inventory.json)。

```powershell
npm --prefix queens-x run web
```

## 验证

```powershell
node results/verify.js
npm --prefix queens-x test
npm --prefix queens-x run pairs -- 22970 3
```

只有第一条不需要本地游戏脚本。测试包含 89 个场景初始化、原版状态转移对照、可见信息边界、回溯、装备和网页接口。配对命令按种子检查整局结果，见 [实验方法](RESULTS.md)。可选的 [.NET 宿主](../queens-x-dotnet/README.md) 有单独的编译和对照步骤。
