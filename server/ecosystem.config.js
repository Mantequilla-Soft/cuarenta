module.exports = {
  apps: [
    {
      name: 'cuarenta',
      cwd: '/srv/code/cuarenta/server',
      script: 'src/main.ts',
      interpreter: '/home/bacanador/.nvm/versions/node/v24.24.0/bin/node',
      interpreter_args: '--env-file=.env --import tsx',
    },
  ],
};
