# Queens X 的 .NET 8 宿主

宿主负责命令行、多种子批处理和进程内的 V8 实例。游戏规则和搜索仍由 JavaScript 执行。`reference/` 里的文件是固定的搜索与适配器版本，启动时会核对哈希。此入口可以使用模拟牌序，和 [可见手牌实验](../docs/RESULTS.md) 的信息条件不同。

先按 [快速开始](../README.md#先看一局) 准备本地规则脚本，再用 .NET 8 SDK 从仓库根目录编译。首次编译会还原项目声明的 Microsoft.ClearScript.Complete 包。

```powershell
dotnet build queens-x-dotnet/queens-x-dotnet.csproj -c Release
node queens-x-dotnet/tools/compare-node.js '1101#1' '1503#1'
```

这两项分别是 1-1「数字」和 5-3「波卡托罗模式」的种子 1。对照脚本按相同预算运行两个宿主，默认使用快速搜索。要比较脚本里的全部样本并开启验证与回溯，可运行以下命令。

```powershell
node queens-x-dotnet/tools/compare-node.js --full-policy
```

单独试一批种子时，下面的装备依次是「透视眼镜·命、烈焰、压平、吸收」。每个工作线程有独立的 V8 实例。增加线程通常也会增加内存用量。不同宿主在时间截止前可能展开不同数量的节点，比较耗时时请同时检查扩展数和结果。

```powershell
dotnet run --project queens-x-dotnet -c Release --no-build -- --mode batch --chapter 1101 --skills 501,203,301,305 --seeds 1,2,3 --workers 2 --ms 500
```
