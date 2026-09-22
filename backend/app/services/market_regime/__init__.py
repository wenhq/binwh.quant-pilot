"""market_regime ML 模块 — 市场状态识别闭环.

两阶段框架 (设计见 docs/detailed-design.md market_regime 章节; 原始 plan 已删,见 git 历史):
- 阶段一: 无监督 HMM 发现状态 (平静/动荡)
- 阶段二: 监督逻辑回归预测未来状态

方案 B: A股 / 港股各自独立 pipeline (不假设同步).
"""
