DBDraft 命令行（服务器版）

支持 CentOS Stream 8/9、Rocky Linux 8 及以上、Ubuntu 20.04 及以上（x86_64，glibc 2.28 及以上）。
自带 Node，不需要另外安装；没有图形界面。

安装
  .rpm：sudo rpm -i dbdraft-*.x86_64.rpm      （装到 /opt/dbdraft，命令是 dbdraft）
  .deb：sudo dpkg -i dbdraft_*_amd64.deb
  .tar.gz：解压到任意目录，运行 <目录>/bin/dbdraft，或把 bin 目录加进 PATH

使用连接
  1. 授权：dbdraft conn allow <连接名> --project <项目.dbm>
     要在终端里输入连接名确认，脚本和 Agent 不能代为确认。
  2. 密码（二选一）：
     dbdraft conn password <连接名> --project <项目.dbm>
       在终端里输入，加密保存在 ~/.config/dbdraft，只有本用户能读。
     环境变量 DBDRAFT_PASSWORD_<连接标识>
       变量名见 dbdraft info 输出里的 passwordEnv。
  3. 查询：dbdraft query "select ..." --conn <连接名> --project <项目.dbm>

命令行只执行只读查询。完整说明：dbdraft help、dbdraft guide。
配置和数据目录：~/.config/dbdraft（可用环境变量 DBDRAFT_HOME 改）。
