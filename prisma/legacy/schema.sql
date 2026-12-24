-- DDL snapshot of stockdb (RDS), exported 2026-11-06T00:50:11.415Z
-- Reference for prisma/legacy-models.prisma.ts mapping. Read-only dump.

-- ===== alembic_version =====
CREATE TABLE `alembic_version` (
  `version_num` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  PRIMARY KEY (`version_num`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== etf_daily_klines =====
CREATE TABLE `etf_daily_klines` (
  `id` int NOT NULL AUTO_INCREMENT,
  `etf_id` int NOT NULL,
  `trade_date` date NOT NULL,
  `open` decimal(14,6) NOT NULL,
  `close` decimal(14,6) NOT NULL,
  `high` decimal(14,6) NOT NULL,
  `low` decimal(14,6) NOT NULL,
  `volume` bigint NOT NULL,
  `amount` decimal(22,6) DEFAULT NULL,
  `adj_factor` decimal(14,6) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_etf_date` (`etf_id`,`trade_date`),
  KEY `ix_etf_daily_klines_etf_id` (`etf_id`),
  CONSTRAINT `etf_daily_klines_ibfk_1` FOREIGN KEY (`etf_id`) REFERENCES `etfs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=101512 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== etfs =====
CREATE TABLE `etfs` (
  `id` int NOT NULL AUTO_INCREMENT,
  `code` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `name` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `tracks` varchar(128) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ix_etfs_code` (`code`)
) ENGINE=InnoDB AUTO_INCREMENT=26 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== fund_daily_klines =====
CREATE TABLE `fund_daily_klines` (
  `id` int NOT NULL AUTO_INCREMENT,
  `fund_id` int NOT NULL,
  `trade_date` date NOT NULL,
  `unit_nav` decimal(12,4) DEFAULT NULL,
  `acc_nav` decimal(12,4) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_fund_date` (`fund_id`,`trade_date`),
  KEY `ix_fund_daily_klines_fund_id` (`fund_id`),
  CONSTRAINT `fund_daily_klines_ibfk_1` FOREIGN KEY (`fund_id`) REFERENCES `funds` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== funds =====
CREATE TABLE `funds` (
  `id` int NOT NULL AUTO_INCREMENT,
  `code` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `name` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `fund_type` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ix_funds_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== import_errors =====
CREATE TABLE `import_errors` (
  `id` int NOT NULL AUTO_INCREMENT,
  `asset_type` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `code` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `source` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `error_msg` varchar(512) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT (now()),
  `retried_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_import_errors_code` (`code`),
  KEY `ix_import_errors_asset_type` (`asset_type`)
) ENGINE=InnoDB AUTO_INCREMENT=12 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== index_daily_klines =====
CREATE TABLE `index_daily_klines` (
  `id` int NOT NULL AUTO_INCREMENT,
  `index_id` int NOT NULL,
  `trade_date` date NOT NULL,
  `open` decimal(12,3) NOT NULL,
  `close` decimal(12,3) NOT NULL,
  `high` decimal(12,3) NOT NULL,
  `low` decimal(12,3) NOT NULL,
  `volume` bigint NOT NULL,
  `amount` decimal(20,3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_index_date` (`index_id`,`trade_date`),
  KEY `ix_index_daily_klines_index_id` (`index_id`),
  CONSTRAINT `index_daily_klines_ibfk_1` FOREIGN KEY (`index_id`) REFERENCES `indices` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=286918 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== indicator_values =====
CREATE TABLE `indicator_values` (
  `id` int NOT NULL AUTO_INCREMENT,
  `asset_type` varchar(8) COLLATE utf8mb4_general_ci NOT NULL,
  `code` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `trade_date` date NOT NULL,
  `macd_dif` decimal(14,6) DEFAULT NULL,
  `macd_dea` decimal(14,6) DEFAULT NULL,
  `macd_hist` decimal(14,6) DEFAULT NULL,
  `rsi` decimal(8,4) DEFAULT NULL,
  `boll_upper` decimal(14,6) DEFAULT NULL,
  `boll_mid` decimal(14,6) DEFAULT NULL,
  `boll_lower` decimal(14,6) DEFAULT NULL,
  `keltner_upper` decimal(14,6) DEFAULT NULL,
  `keltner_mid` decimal(14,6) DEFAULT NULL,
  `keltner_lower` decimal(14,6) DEFAULT NULL,
  `atr` decimal(14,6) DEFAULT NULL,
  `adjust_mode` varchar(8) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'forward',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_indicator_asset_date` (`asset_type`,`code`,`adjust_mode`,`trade_date`),
  KEY `ix_indicator_values_trade_date` (`trade_date`),
  KEY `ix_indicator_values_asset_type` (`asset_type`),
  KEY `ix_indicator_values_code` (`code`)
) ENGINE=InnoDB AUTO_INCREMENT=215687 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== indices =====
CREATE TABLE `indices` (
  `id` int NOT NULL AUTO_INCREMENT,
  `code` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `name` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `market` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ix_indices_code` (`code`)
) ENGINE=InnoDB AUTO_INCREMENT=15 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== instruments =====
CREATE TABLE `instruments` (
  `code` varchar(32) COLLATE utf8mb4_general_ci NOT NULL,
  `name` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `asset_type` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `market` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `category` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `data_source` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `tracks_index` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `note` varchar(128) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`code`),
  KEY `ix_instruments_asset_type` (`asset_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== invitations =====
CREATE TABLE `invitations` (
  `id` int NOT NULL AUTO_INCREMENT,
  `token_hash` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `note` varchar(200) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `created_by` int NOT NULL,
  `created_at` datetime NOT NULL,
  `expires_at` datetime NOT NULL,
  `used_by` int DEFAULT NULL,
  `used_at` datetime DEFAULT NULL,
  `revoked_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ix_invitations_token_hash` (`token_hash`),
  KEY `created_by` (`created_by`),
  KEY `used_by` (`used_by`),
  KEY `ix_invitations_expires_at` (`expires_at`),
  CONSTRAINT `invitations_ibfk_1` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`),
  CONSTRAINT `invitations_ibfk_2` FOREIGN KEY (`used_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== regime_runs =====
CREATE TABLE `regime_runs` (
  `id` int NOT NULL AUTO_INCREMENT,
  `market` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `algorithm` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `classifier` varchar(32) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `params` json DEFAULT NULL,
  `metrics` json DEFAULT NULL,
  `trained_at` datetime NOT NULL DEFAULT (now()),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=17 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== regime_states =====
CREATE TABLE `regime_states` (
  `id` int NOT NULL AUTO_INCREMENT,
  `run_id` int NOT NULL,
  `trade_date` date NOT NULL,
  `state_label` int NOT NULL,
  `state_prob` float DEFAULT NULL,
  `features_snapshot` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_run_date` (`run_id`,`trade_date`),
  KEY `ix_regime_states_run_id` (`run_id`),
  CONSTRAINT `regime_states_ibfk_1` FOREIGN KEY (`run_id`) REFERENCES `regime_runs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=78483 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== stock_daily_klines =====
CREATE TABLE `stock_daily_klines` (
  `stock_id` int NOT NULL,
  `trade_date` date NOT NULL,
  `open` decimal(12,3) NOT NULL,
  `close` decimal(12,3) NOT NULL,
  `high` decimal(12,3) NOT NULL,
  `low` decimal(12,3) NOT NULL,
  `volume` bigint NOT NULL,
  `amount` decimal(20,3) DEFAULT NULL,
  `adj_factor` decimal(12,6) DEFAULT NULL,
  `pre_close` decimal(12,3) DEFAULT NULL,
  `status` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`stock_id`,`trade_date`),
  KEY `ix_trade_date` (`trade_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
/*!50500 PARTITION BY RANGE  COLUMNS(trade_date)
(PARTITION p_early VALUES LESS THAN ('1990-01-01') ENGINE = InnoDB,
 PARTITION p1990 VALUES LESS THAN ('1991-01-01') ENGINE = InnoDB,
 PARTITION p1991 VALUES LESS THAN ('1992-01-01') ENGINE = InnoDB,
 PARTITION p1992 VALUES LESS THAN ('1993-01-01') ENGINE = InnoDB,
 PARTITION p1993 VALUES LESS THAN ('1994-01-01') ENGINE = InnoDB,
 PARTITION p1994 VALUES LESS THAN ('1995-01-01') ENGINE = InnoDB,
 PARTITION p1995 VALUES LESS THAN ('1996-01-01') ENGINE = InnoDB,
 PARTITION p1996 VALUES LESS THAN ('1997-01-01') ENGINE = InnoDB,
 PARTITION p1997 VALUES LESS THAN ('1998-01-01') ENGINE = InnoDB,
 PARTITION p1998 VALUES LESS THAN ('1999-01-01') ENGINE = InnoDB,
 PARTITION p1999 VALUES LESS THAN ('2000-01-01') ENGINE = InnoDB,
 PARTITION p2000 VALUES LESS THAN ('2001-01-01') ENGINE = InnoDB,
 PARTITION p2001 VALUES LESS THAN ('2002-01-01') ENGINE = InnoDB,
 PARTITION p2002 VALUES LESS THAN ('2003-01-01') ENGINE = InnoDB,
 PARTITION p2003 VALUES LESS THAN ('2004-01-01') ENGINE = InnoDB,
 PARTITION p2004 VALUES LESS THAN ('2005-01-01') ENGINE = InnoDB,
 PARTITION p2005 VALUES LESS THAN ('2006-01-01') ENGINE = InnoDB,
 PARTITION p2006 VALUES LESS THAN ('2007-01-01') ENGINE = InnoDB,
 PARTITION p2007 VALUES LESS THAN ('2008-01-01') ENGINE = InnoDB,
 PARTITION p2008 VALUES LESS THAN ('2009-01-01') ENGINE = InnoDB,
 PARTITION p2009 VALUES LESS THAN ('2010-01-01') ENGINE = InnoDB,
 PARTITION p2010 VALUES LESS THAN ('2011-01-01') ENGINE = InnoDB,
 PARTITION p2011 VALUES LESS THAN ('2012-01-01') ENGINE = InnoDB,
 PARTITION p2012 VALUES LESS THAN ('2013-01-01') ENGINE = InnoDB,
 PARTITION p2013 VALUES LESS THAN ('2014-01-01') ENGINE = InnoDB,
 PARTITION p2014 VALUES LESS THAN ('2015-01-01') ENGINE = InnoDB,
 PARTITION p2015 VALUES LESS THAN ('2016-01-01') ENGINE = InnoDB,
 PARTITION p2016 VALUES LESS THAN ('2017-01-01') ENGINE = InnoDB,
 PARTITION p2017 VALUES LESS THAN ('2018-01-01') ENGINE = InnoDB,
 PARTITION p2018 VALUES LESS THAN ('2019-01-01') ENGINE = InnoDB,
 PARTITION p2019 VALUES LESS THAN ('2020-01-01') ENGINE = InnoDB,
 PARTITION p2020 VALUES LESS THAN ('2021-01-01') ENGINE = InnoDB,
 PARTITION p2021 VALUES LESS THAN ('2022-01-01') ENGINE = InnoDB,
 PARTITION p2022 VALUES LESS THAN ('2023-01-01') ENGINE = InnoDB,
 PARTITION p2023 VALUES LESS THAN ('2024-01-01') ENGINE = InnoDB,
 PARTITION p2024 VALUES LESS THAN ('2025-01-01') ENGINE = InnoDB,
 PARTITION p2025 VALUES LESS THAN ('2026-01-01') ENGINE = InnoDB,
 PARTITION p2026 VALUES LESS THAN ('2027-01-01') ENGINE = InnoDB,
 PARTITION p2027 VALUES LESS THAN ('2028-01-01') ENGINE = InnoDB,
 PARTITION p2028 VALUES LESS THAN ('2029-01-01') ENGINE = InnoDB,
 PARTITION p2029 VALUES LESS THAN ('2030-01-01') ENGINE = InnoDB,
 PARTITION p2030 VALUES LESS THAN ('2031-01-01') ENGINE = InnoDB,
 PARTITION p2031 VALUES LESS THAN ('2032-01-01') ENGINE = InnoDB,
 PARTITION p2032 VALUES LESS THAN ('2033-01-01') ENGINE = InnoDB,
 PARTITION p2033 VALUES LESS THAN ('2034-01-01') ENGINE = InnoDB,
 PARTITION p2034 VALUES LESS THAN ('2035-01-01') ENGINE = InnoDB,
 PARTITION p2035 VALUES LESS THAN ('2036-01-01') ENGINE = InnoDB,
 PARTITION p2036 VALUES LESS THAN ('2037-01-01') ENGINE = InnoDB,
 PARTITION p2037 VALUES LESS THAN ('2038-01-01') ENGINE = InnoDB,
 PARTITION p2038 VALUES LESS THAN ('2039-01-01') ENGINE = InnoDB,
 PARTITION p2039 VALUES LESS THAN ('2040-01-01') ENGINE = InnoDB,
 PARTITION p2040 VALUES LESS THAN ('2041-01-01') ENGINE = InnoDB,
 PARTITION p2041 VALUES LESS THAN ('2042-01-01') ENGINE = InnoDB,
 PARTITION p2042 VALUES LESS THAN ('2043-01-01') ENGINE = InnoDB,
 PARTITION p2043 VALUES LESS THAN ('2044-01-01') ENGINE = InnoDB,
 PARTITION p2044 VALUES LESS THAN ('2045-01-01') ENGINE = InnoDB,
 PARTITION p2045 VALUES LESS THAN ('2046-01-01') ENGINE = InnoDB,
 PARTITION p2046 VALUES LESS THAN ('2047-01-01') ENGINE = InnoDB,
 PARTITION p2047 VALUES LESS THAN ('2048-01-01') ENGINE = InnoDB,
 PARTITION p2048 VALUES LESS THAN ('2049-01-01') ENGINE = InnoDB,
 PARTITION p2049 VALUES LESS THAN ('2050-01-01') ENGINE = InnoDB,
 PARTITION p2050 VALUES LESS THAN ('2051-01-01') ENGINE = InnoDB,
 PARTITION p2051 VALUES LESS THAN ('2052-01-01') ENGINE = InnoDB,
 PARTITION p2052 VALUES LESS THAN ('2053-01-01') ENGINE = InnoDB,
 PARTITION p2053 VALUES LESS THAN ('2054-01-01') ENGINE = InnoDB,
 PARTITION p2054 VALUES LESS THAN ('2055-01-01') ENGINE = InnoDB,
 PARTITION p2055 VALUES LESS THAN ('2056-01-01') ENGINE = InnoDB,
 PARTITION p2056 VALUES LESS THAN ('2057-01-01') ENGINE = InnoDB,
 PARTITION p2057 VALUES LESS THAN ('2058-01-01') ENGINE = InnoDB,
 PARTITION p2058 VALUES LESS THAN ('2059-01-01') ENGINE = InnoDB,
 PARTITION p2059 VALUES LESS THAN ('2060-01-01') ENGINE = InnoDB,
 PARTITION p2060 VALUES LESS THAN ('2061-01-01') ENGINE = InnoDB,
 PARTITION p2061 VALUES LESS THAN ('2062-01-01') ENGINE = InnoDB,
 PARTITION p2062 VALUES LESS THAN ('2063-01-01') ENGINE = InnoDB,
 PARTITION p2063 VALUES LESS THAN ('2064-01-01') ENGINE = InnoDB,
 PARTITION p2064 VALUES LESS THAN ('2065-01-01') ENGINE = InnoDB,
 PARTITION p2065 VALUES LESS THAN ('2066-01-01') ENGINE = InnoDB,
 PARTITION p2066 VALUES LESS THAN ('2067-01-01') ENGINE = InnoDB,
 PARTITION p2067 VALUES LESS THAN ('2068-01-01') ENGINE = InnoDB,
 PARTITION p2068 VALUES LESS THAN ('2069-01-01') ENGINE = InnoDB,
 PARTITION p2069 VALUES LESS THAN ('2070-01-01') ENGINE = InnoDB,
 PARTITION p2070 VALUES LESS THAN ('2071-01-01') ENGINE = InnoDB,
 PARTITION p2071 VALUES LESS THAN ('2072-01-01') ENGINE = InnoDB,
 PARTITION p2072 VALUES LESS THAN ('2073-01-01') ENGINE = InnoDB,
 PARTITION p2073 VALUES LESS THAN ('2074-01-01') ENGINE = InnoDB,
 PARTITION p2074 VALUES LESS THAN ('2075-01-01') ENGINE = InnoDB,
 PARTITION p2075 VALUES LESS THAN ('2076-01-01') ENGINE = InnoDB,
 PARTITION p2076 VALUES LESS THAN ('2077-01-01') ENGINE = InnoDB,
 PARTITION p2077 VALUES LESS THAN ('2078-01-01') ENGINE = InnoDB,
 PARTITION p2078 VALUES LESS THAN ('2079-01-01') ENGINE = InnoDB,
 PARTITION p2079 VALUES LESS THAN ('2080-01-01') ENGINE = InnoDB,
 PARTITION p2080 VALUES LESS THAN ('2081-01-01') ENGINE = InnoDB,
 PARTITION p2081 VALUES LESS THAN ('2082-01-01') ENGINE = InnoDB,
 PARTITION p2082 VALUES LESS THAN ('2083-01-01') ENGINE = InnoDB,
 PARTITION p2083 VALUES LESS THAN ('2084-01-01') ENGINE = InnoDB,
 PARTITION p2084 VALUES LESS THAN ('2085-01-01') ENGINE = InnoDB,
 PARTITION p2085 VALUES LESS THAN ('2086-01-01') ENGINE = InnoDB,
 PARTITION p2086 VALUES LESS THAN ('2087-01-01') ENGINE = InnoDB,
 PARTITION p2087 VALUES LESS THAN ('2088-01-01') ENGINE = InnoDB,
 PARTITION p2088 VALUES LESS THAN ('2089-01-01') ENGINE = InnoDB,
 PARTITION p2089 VALUES LESS THAN ('2090-01-01') ENGINE = InnoDB,
 PARTITION p2090 VALUES LESS THAN ('2091-01-01') ENGINE = InnoDB,
 PARTITION p2091 VALUES LESS THAN ('2092-01-01') ENGINE = InnoDB,
 PARTITION p2092 VALUES LESS THAN ('2093-01-01') ENGINE = InnoDB,
 PARTITION p2093 VALUES LESS THAN ('2094-01-01') ENGINE = InnoDB,
 PARTITION p2094 VALUES LESS THAN ('2095-01-01') ENGINE = InnoDB,
 PARTITION p2095 VALUES LESS THAN ('2096-01-01') ENGINE = InnoDB,
 PARTITION p2096 VALUES LESS THAN ('2097-01-01') ENGINE = InnoDB,
 PARTITION p2097 VALUES LESS THAN ('2098-01-01') ENGINE = InnoDB,
 PARTITION p2098 VALUES LESS THAN ('2099-01-01') ENGINE = InnoDB,
 PARTITION p2099 VALUES LESS THAN ('2100-01-01') ENGINE = InnoDB,
 PARTITION p_max VALUES LESS THAN (MAXVALUE) ENGINE = InnoDB) */

-- ===== stock_monthly_klines =====
CREATE TABLE `stock_monthly_klines` (
  `stock_id` int NOT NULL,
  `trade_date` date NOT NULL,
  `open` decimal(12,3) NOT NULL,
  `close` decimal(12,3) NOT NULL,
  `high` decimal(12,3) NOT NULL,
  `low` decimal(12,3) NOT NULL,
  `volume` bigint NOT NULL,
  `amount` decimal(20,3) DEFAULT NULL,
  `adj_factor` decimal(12,6) DEFAULT NULL,
  PRIMARY KEY (`stock_id`,`trade_date`),
  KEY `ix_stock_monthly_klines_trade_date` (`trade_date`),
  CONSTRAINT `stock_monthly_klines_ibfk_1` FOREIGN KEY (`stock_id`) REFERENCES `stocks` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== stock_weekly_klines =====
CREATE TABLE `stock_weekly_klines` (
  `stock_id` int NOT NULL,
  `trade_date` date NOT NULL,
  `open` decimal(12,3) NOT NULL,
  `close` decimal(12,3) NOT NULL,
  `high` decimal(12,3) NOT NULL,
  `low` decimal(12,3) NOT NULL,
  `volume` bigint NOT NULL,
  `amount` decimal(20,3) DEFAULT NULL,
  `adj_factor` decimal(12,6) DEFAULT NULL,
  PRIMARY KEY (`stock_id`,`trade_date`),
  KEY `ix_stock_weekly_klines_trade_date` (`trade_date`),
  CONSTRAINT `stock_weekly_klines_ibfk_1` FOREIGN KEY (`stock_id`) REFERENCES `stocks` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== stocks =====
CREATE TABLE `stocks` (
  `id` int NOT NULL AUTO_INCREMENT,
  `code` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `name` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `market` varchar(16) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ix_stocks_code` (`code`)
) ENGINE=InnoDB AUTO_INCREMENT=5961 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== system_settings =====
CREATE TABLE `system_settings` (
  `setting_key` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `setting_value` varchar(16) COLLATE utf8mb4_general_ci NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci

-- ===== users =====
CREATE TABLE `users` (
  `id` int NOT NULL AUTO_INCREMENT,
  `username` varchar(64) COLLATE utf8mb4_general_ci NOT NULL,
  `hashed_password` varchar(128) COLLATE utf8mb4_general_ci NOT NULL,
  `is_active` tinyint(1) NOT NULL,
  `created_at` datetime NOT NULL DEFAULT (now()),
  `role` varchar(16) COLLATE utf8mb4_general_ci NOT NULL DEFAULT 'user',
  `email` varchar(320) COLLATE utf8mb4_general_ci DEFAULT NULL,
  `nickname` varchar(64) COLLATE utf8mb4_general_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ix_users_username` (`username`),
  UNIQUE KEY `ix_users_email` (`email`)
) ENGINE=InnoDB AUTO_INCREMENT=6 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
