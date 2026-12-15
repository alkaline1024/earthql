import { MSSQL, MySQL, PostgreSQL, SQLDialect, StandardSQL } from '@codemirror/lang-sql';
import type { DriverId } from '@earthql/core';

const SparkSQL = SQLDialect.define({
  ...((StandardSQL as any).spec ?? {}),
  identifierQuotes: '`',
  keywords:
    'select from where group by having order limit offset join inner left right full outer cross on using as and or not in is null like ilike rlike between case when then else end with union all distinct insert into values update set delete merge create table view schema catalog database replace if exists drop alter add column columns describe show tables schemas catalogs use comment tblproperties partitioned location using delta cluster qualify pivot unpivot lateral explode true false',
  types: 'string int bigint smallint tinyint double float decimal boolean date timestamp timestamp_ntz binary array map struct void interval',
});

export const SQL_EDITOR_DIALECTS: Record<DriverId, SQLDialect> = { postgres: PostgreSQL, mysql: MySQL, mssql: MSSQL, databricks: SparkSQL };
