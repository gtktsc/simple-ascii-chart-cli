import { execSync, spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import path from 'path';

import { registerCliUsageSnapshotTests } from './cli-usage-snapshots';

type CliResult = {
  code: number | null;
  stdout: string;
  stderr: string;
};

type InteractiveStep = {
  delayMs?: number;
  signal?: NodeJS.Signals;
  write?: string;
};

const clearFrame = '\x1b[2J\x1b[H';
const projectRootPath = path.resolve(__dirname, '../..');
let runtimeCliPath = path.resolve(__dirname, '../../dist/cli.js');

jest.setTimeout(60_000);

const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const runCli = (
  args: string[],
  {
    stdin,
    closeStdin = true,
  }: {
    stdin?: string;
    closeStdin?: boolean;
  } = {},
): Promise<CliResult> => {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [runtimeCliPath, ...args], {
      cwd: projectRootPath,
      stdio: 'pipe',
      env: {
        ...process.env,
        NODE_PATH: path.join(projectRootPath, 'node_modules'),
      },
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });

    if (stdin !== undefined) {
      child.stdin.write(stdin);
    }

    if (closeStdin) {
      child.stdin.end();
    }
  });
};

const runCliInteractive = (args: string[], steps: InteractiveStep[]): Promise<CliResult> => {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [runtimeCliPath, ...args], {
      cwd: projectRootPath,
      stdio: 'pipe',
      env: {
        ...process.env,
        NODE_PATH: path.join(projectRootPath, 'node_modules'),
      },
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });

    void (async () => {
      for (const step of steps) {
        if (step.delayMs && step.delayMs > 0) {
          await sleep(step.delayMs);
        }

        if (step.signal) {
          child.kill(step.signal);
        }

        if (step.write !== undefined && !child.stdin.destroyed) {
          child.stdin.write(step.write);
        }
      }

      if (!child.stdin.destroyed) {
        child.stdin.end();
      }
    })().catch(reject);
  });
};

const getFrames = (renderOutput: string) => renderOutput.split(clearFrame).filter(Boolean);

const stripAnsi = (value: string) => value.replace(/\u001b\[[0-9;]*m/g, '');

describe('plotter script', () => {
  let tempDir = '';

  beforeAll(async () => {
    execSync('npm run build --silent', {
      cwd: projectRootPath,
      stdio: 'pipe',
    });

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'simple-ascii-chart-cli-'));
    const copiedDistPath = path.join(tempDir, 'dist-copy');
    await fs.cp(path.join(projectRootPath, 'dist'), copiedDistPath, {
      recursive: true,
    });
    runtimeCliPath = path.join(copiedDistPath, 'cli.js');
  });

  afterAll(async () => {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('returns an actionable error when non-stream mode receives no input', async () => {
    const output = await runCli([]);

    expect(output.code).toBe(1);
    expect(output.stderr).toMatch(/Stdin is empty|Missing input/);
  });

  it('outputs a plot when given valid JSON input', async () => {
    const validInput = JSON.stringify([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);

    const output = await runCli(['--input', validInput]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toContain('└┬┬┬▶');
  });

  it('shows an actionable error for invalid --input JSON', async () => {
    const output = await runCli(['--input', '[ invalid json']);

    expect(output.code).toBe(1);
    expect(output.stderr).toContain('Invalid --input JSON');
  });

  it('shows an actionable error when --input is provided but empty', async () => {
    const output = await runCli(['--input', '']);

    expect(output.code).toBe(1);
    expect(output.stderr).toContain('--input` was provided but empty');
  });

  it('supports static plotting from stdin when --input is omitted', async () => {
    const output = await runCli([], {
      stdin: '1 1\n2 2\n3 3\n',
    });

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toContain('└┬┬┬▶');
  });

  it('supports --input-file with JSON data', async () => {
    const inputFile = path.join(tempDir, 'sample.json');
    await fs.writeFile(inputFile, '[[1,1],[2,2],[3,3]]', 'utf8');

    const output = await runCli(['--input-file', inputFile]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toContain('└┬┬┬▶');
  });

  it('supports CSV parsing with header and named columns', async () => {
    const inputFile = path.join(tempDir, 'cpu.csv');
    await fs.writeFile(inputFile, 'timestamp,cpu,idle\n1,10,90\n2,20,80\n3,30,70\n', 'utf8');

    const output = await runCli([
      '--input-file',
      inputFile,
      '--format',
      'csv',
      '--header',
      '--x-col',
      'timestamp',
      '--y-col',
      'cpu',
      '--height',
      '6',
      '--width',
      '20',
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toContain('30');
  });

  it('supports TSV and custom delimiter parsing in static mode', async () => {
    const tsvFile = path.join(tempDir, 'cpu.tsv');
    await fs.writeFile(tsvFile, '1\t11\n2\t22\n3\t33\n', 'utf8');

    const tsvOutput = await runCli([
      '--input-file',
      tsvFile,
      '--format',
      'tsv',
      '--height',
      '6',
      '--width',
      '20',
    ]);

    expect(tsvOutput.code).toBe(0);
    expect(tsvOutput.stderr).toBe('');
    expect(tsvOutput.stdout).toContain('33');

    const pipeFile = path.join(tempDir, 'cpu.dat');
    await fs.writeFile(pipeFile, '1|7\n2|8\n3|9\n', 'utf8');

    const delimitedOutput = await runCli([
      '--input-file',
      pipeFile,
      '--format',
      'space',
      '--delimiter',
      '|',
      '--height',
      '6',
      '--width',
      '20',
    ]);

    expect(delimitedOutput.code).toBe(0);
    expect(delimitedOutput.stderr).toBe('');
    expect(delimitedOutput.stdout).toContain('9');
  });

  it('supports stream mode without --input and exits cleanly when stdin closes', async () => {
    const output = await runCli(
      ['--stream', '--window', '5', '--height', '8', '--width', '30', '--yRange', '0', '100'],
      {
        stdin: '10\n20\n30\n',
      },
    );

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toContain(clearFrame);

    const frames = getFrames(output.stdout);
    const lastFrame = frames[frames.length - 1] ?? '';

    expect(lastFrame).toContain('30');
    expect(lastFrame).toContain('+0s');
    expect(lastFrame).not.toContain(':');
  });

  it('accepts NUMBER and X,Y stream formats, ignores invalid rows, and enforces window size', async () => {
    const output = await runCli(['--stream', '--window', '2', '--height', '8', '--refresh-ms', '0'], {
      stdin: '1,111\n2,222\nnope\n333\n',
    });

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');

    const frames = getFrames(output.stdout);
    const lastFrame = frames[frames.length - 1] ?? '';

    expect(lastFrame).toContain('333');
    expect(lastFrame).toContain('222');
    expect(lastFrame).not.toContain('111');
  });

  it('supports --rate in stream mode', async () => {
    const oneSample = await runCli(['--stream', '--rate', '--refresh-ms', '0'], {
      stdin: '100\n',
    });

    expect(oneSample.code).toBe(0);
    expect(oneSample.stdout).not.toContain(clearFrame);
  });

  it('supports --series 2 stream parsing', async () => {
    const output = await runCli(['--stream', '--series', '2', '--refresh-ms', '0', '--height', '8'], {
      stdin: '10 20\n20 10\n',
    });

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toContain(clearFrame);
    expect(output.stdout).toContain('\u001b[36m');
    expect(output.stdout).toContain('\u001b[33m');
  });

  it('handles SIGWINCH while streaming without crashing', async () => {
    const output = await runCliInteractive(['--stream', '--refresh-ms', '0', '--height', '8'], [
      { write: '10\n' },
      { delayMs: 10, signal: 'SIGWINCH' },
      { delayMs: 10, write: '20\n' },
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toContain(clearFrame);
  });

  it('supports --passthrough by forwarding stdin to stdout and charting to stderr', async () => {
    const output = await runCli(['--stream', '--passthrough', '--refresh-ms', '0', '--height', '8'], {
      stdin: '10\n20\n',
    });

    expect(output.code).toBe(0);
    expect(output.stdout).toContain('10\n20\n');
    expect(output.stdout).not.toContain(clearFrame);
    expect(output.stderr).toContain(clearFrame);
  });

  it('rejects --passthrough outside stream mode', async () => {
    const output = await runCli(['--passthrough']);

    expect(output.code).toBe(1);
    expect(output.stderr).toContain('--passthrough is only supported with --stream mode');
  });

  it('rejects --rate outside stream mode', async () => {
    const output = await runCli(['--rate']);

    expect(output.code).toBe(1);
    expect(output.stderr).toContain('--rate is only supported with --stream mode');
  });

  it('renders thresholds from JSON object and JSON array strings', async () => {
    const fromObject = await runCli([
      '--input',
      '[[1,1],[2,2],[3,3]]',
      '--thresholds',
      '{"y":2,"color":"ansiRed"}',
    ]);

    expect(fromObject.code).toBe(0);
    expect(fromObject.stderr).toBe('');
    expect(fromObject.stdout).toContain('\u001b[31m');

    const fromArray = await runCli([
      '--input',
      '[[1,1],[2,2],[3,3]]',
      '--thresholds',
      '[{"y":2,"color":"ansiRed"},{"y":3,"color":"ansiGreen"}]',
    ]);

    expect(fromArray.code).toBe(0);
    expect(fromArray.stderr).toBe('');
    expect(fromArray.stdout).toContain('\u001b[31m');
    expect(fromArray.stdout).toContain('\u001b[32m');
  });

  it('renders points from JSON object and JSON array strings', async () => {
    const fromObject = await runCli([
      '--input',
      '[[1,1],[2,1],[3,1]]',
      '--yRange',
      '0',
      '4',
      '--points',
      '{"x":2,"y":3,"color":"ansiGreen"}',
    ]);

    expect(fromObject.code).toBe(0);
    expect(fromObject.stderr).toBe('');
    expect(fromObject.stdout).toContain('\u001b[32m');

    const fromArray = await runCli([
      '--input',
      '[[1,1],[2,1],[3,1]]',
      '--yRange',
      '0',
      '4',
      '--points',
      '[{"x":1,"y":3,"color":"ansiRed"},{"x":3,"y":3,"color":"ansiGreen"}]',
    ]);

    expect(fromArray.code).toBe(0);
    expect(fromArray.stderr).toBe('');
    expect(fromArray.stdout).toContain('\u001b[31m');
    expect(fromArray.stdout).toContain('\u001b[32m');
  });

  it('applies symbols.point to highlighted points', async () => {
    const output = await runCli([
      '--input',
      '[[1,1],[2,2]]',
      '--points',
      '{"x":2,"y":2}',
      '--symbols',
      '{"point":"*"}',
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toContain('*');
  });

  it('supports legacy tokenized JSON input for thresholds and points', async () => {
    const output = await runCli([
      '--input',
      '[[1,1],[2,1],[3,1]]',
      '--yRange',
      '0',
      '4',
      '--thresholds',
      '{"y":2,"color":"ansiRed"}',
      '{"y":3,"color":"ansiGreen"}',
      '--points',
      '{"x":2,"y":3,"color":"ansiWhite"}',
      '{"x":3,"y":3,"color":"ansiCyan"}',
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toContain('\u001b[32m');
    expect(output.stdout).toContain('\u001b[36m');
    expect(output.stdout).toContain('\u001b[37m');
  });

  it('ignores invalid thresholds/points payloads with warnings and still renders', async () => {
    const output = await runCli([
      '--input',
      '[[1,1],[2,2],[3,3]]',
      '--thresholds',
      'not-json',
      '--points',
      'not-json',
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toContain('Ignoring invalid --thresholds payload');
    expect(output.stderr).toContain('Ignoring invalid --points payload');
    expect(output.stdout).toContain('└┬┬┬▶');
  });

  it('accepts --debugMode and exposes it in --help', async () => {
    const helpOutput = await runCli(['--help']);
    expect(helpOutput.code).toBe(0);
    expect(helpOutput.stdout).toContain('--debugMode');

    const runOutput = await runCli([
      '--input',
      '[[1,1],[2,2],[3,3]]',
      '--debugMode',
      'true',
    ]);
    expect(runOutput.code).toBe(0);
    expect(runOutput.stderr).toBe('');
    expect(runOutput.stdout).toContain('└┬┬┬▶');
  });

  it('fails fast for unsupported mode values', async () => {
    const output = await runCli([
      '--input',
      '[[1,1],[2,2],[3,3]]',
      '--mode',
      'banana',
    ]);

    expect(output.code).toBe(1);
    expect(output.stderr).toContain('Invalid values:');
    expect(output.stderr).toContain('mode');
  });

  it('rejects invalid legend payloads with an actionable error', async () => {
    const output = await runCli([
      '--input',
      '[[[1,1],[2,2]],[[1,2],[2,1]]]',
      '--legend',
      '{"position":"middle","series":["A","B"]}',
    ]);

    expect(output.code).toBe(1);
    expect(output.stderr).toContain('Invalid --legend JSON');
  });

  it('fails fast for invalid plot dimensions with actionable errors', async () => {
    const invalidHeight = await runCli(['--input', '[[1,1],[2,2]]', '--height', '-1']);
    expect(invalidHeight.code).toBe(1);
    expect(invalidHeight.stderr).toContain('height must be a positive number');

    const invalidWidth = await runCli(['--input', '[[1,1],[2,2]]', '--width', '-1']);
    expect(invalidWidth.code).toBe(1);
    expect(invalidWidth.stderr).toContain('width must be a positive number');
  });

  it('prints only the error line when argument validation fails', async () => {
    const invalidHeight = await runCli(['--input', '[[1,1],[2,2]]', '--height', '0']);
    expect(invalidHeight.code).toBe(1);
    expect(invalidHeight.stdout).toBe('');
    expect(invalidHeight.stderr).toBe('height must be a positive number\n');

    const invalidWidth = await runCli(['--input', '[[1,1],[2,2]]', '--width', 'abc']);
    expect(invalidWidth.code).toBe(1);
    expect(invalidWidth.stdout).toBe('');
    expect(invalidWidth.stderr).toBe('width must be a positive number or auto\n');

    const invalidMode = await runCli(['--input', '[[1,1],[2,2]]', '--mode', 'banana']);
    expect(invalidMode.code).toBe(1);
    expect(invalidMode.stdout).toBe('');
    expect(invalidMode.stderr).not.toContain('Options:');
    expect(invalidMode.stderr).not.toContain('--input');
  });

  it('still prints the full help for --help', async () => {
    const output = await runCli(['--help']);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(output.stdout).toContain('simple-ascii-chart [options]');
    expect(output.stdout).toContain('Options:');
    expect(output.stdout).toContain('--height');
  });

  it('warns about unknown options and renders the same chart', async () => {
    const input = '[[1,1],[2,2],[3,3]]';
    const expected = await runCli(['--input', input]);
    expect(expected.code).toBe(0);
    expect(expected.stderr).toBe('');

    const mistyped = await runCli(['--input', input, '--heigth', '10']);
    expect(mistyped.code).toBe(0);
    expect(mistyped.stdout).toBe(expected.stdout);
    expect(mistyped.stderr).toBe('Warning: Ignoring unknown option --heigth\n');

    const several = await runCli([
      '--input',
      input,
      '--heigth=10',
      '--hide-x-axs',
      '--no-fil-area',
      '--yrange',
      '0',
      '-z',
    ]);
    expect(several.code).toBe(0);
    expect(several.stdout).toBe(expected.stdout);
    expect(several.stderr).toBe(
      [
        'Warning: Ignoring unknown option --heigth',
        'Warning: Ignoring unknown option --hide-x-axs',
        'Warning: Ignoring unknown option --fil-area',
        'Warning: Ignoring unknown option --yrange',
        'Warning: Ignoring unknown option -z',
        '',
      ].join('\n'),
    );
  });

  it('reports unknown options before a runtime error', async () => {
    const output = await runCli(['--inptu', '[[1,1],[2,2]]']);

    expect(output.code).toBe(1);
    expect(output.stderr).toMatch(
      /^Warning: Ignoring unknown option --inptu\n(Stdin is empty|Missing input)/,
    );
  });

  it('does not warn about declared options in any accepted spelling', async () => {
    const input = '[[1,1],[2,2],[3,3]]';
    const inputFile = path.join(tempDir, 'spellings.csv');
    await fs.writeFile(inputFile, 'x,y\n1,1\n2,2\n3,3\n', 'utf8');
    const toArgs = (commandLine: string): string[] =>
      commandLine.split(' ').map((argument) => (argument === '<file>' ? inputFile : argument));

    const staticCases = [
      // Short aliases.
      [`-i ${input} -h 6 -w 20 -t Title -c ansiRed -o {}`],
      // camelCase names.
      [
        `--input ${input} --xLabel x --yLabel y --yRange 0 5 --axisCenter 1 1 --showTickLabel`,
        '--hideXAxis --hideYAxis --hideXAxisTicks --hideYAxisTicks --fillArea --debugMode false',
        '--titleColor ansiBlue --borderColor ansiGreen --backgroundColor ansiBlack --aspectRatio 2',
        '--customXAxisTicks 1 2 3 --customYAxisTicks 1 2 3 --mode bar --barLayout overlap',
        '--valueLabels true --xAxis {} --yAxis {} --plotOutput stdout',
      ],
      ['--inputFile <file> --xCol x --yCol y --header --refreshMs 0 --lineFormatter ()=>[]'],
      // kebab-case names.
      [
        `--input ${input} --x-label x --y-label y --y-range 0 5 --axis-center 1 1`,
        '--show-tick-label --hide-x-axis --hide-y-axis --hide-x-axis-ticks --hide-y-axis-ticks',
        '--fill-area --debug-mode false --title-color ansiBlue --border-color ansiGreen',
        '--background-color ansiBlack --aspect-ratio 2 --custom-x-axis-ticks 1 2 3',
        '--custom-y-axis-ticks 1 2 3 --mode bar --bar-layout overlap --value-labels true',
        '--x-axis {} --y-axis {} --plot-output stdout',
      ],
      [
        '--input-file <file> --format csv --delimiter , --x-col x --y-col y --header',
        '--refresh-ms 0 --line-formatter ()=>[]',
      ],
      // Negated booleans.
      [
        `--input ${input} --no-fill-area --no-hide-x-axis --no-hideYAxis --no-show-tick-label`,
        '--no-debug-mode --no-header --no-stream --no-rate --no-passthrough --no-verbose',
      ],
      // --name=value syntax.
      [`--input=${input} --height=6 --width=20 --title=Title --mode=line --x-label=x`],
      // Values that start with a dash, repeated options, and arguments after --.
      [`--input ${input} --yRange -5 5 --axis-center -1 -.5 --title=-Title --xLabel -5`],
      [`--input ${input} --color ansiRed --color ansiBlue --fillArea --fill-area`],
      [`--input ${input} -- --heigth 10 -z --no-fil-area`],
      // Remaining options.
      [
        `--method plot --input ${input} --overflow clip --renderer ascii --interpolation step`,
        '--coloring {"type":"gradient","by":"y","colors":["ansiBlue","ansiRed"]}',
        '--thresholds {"y":2} --points {"x":1,"y":2} --formatter (v)=>v --symbols {}',
        '--legend {"position":"bottom","series":["A"]} --series 1 --window 60 --verbose',
      ],
    ];

    for (const parts of staticCases) {
      const commandLine = parts.join(' ');
      const output = await runCli(toArgs(commandLine));

      expect({ commandLine, code: output.code, stderr: output.stderr }).toEqual({
        commandLine,
        code: 0,
        stderr: '',
      });
    }

    const stream = await runCli(
      toArgs(
        '--stream --window 5 --refresh-ms 0 --series 1 --rate --passthrough --plot-output stderr',
      ),
      { stdin: '1\n2\n3\n' },
    );
    expect(stream.code).toBe(0);
    expect(stream.stdout).toBe('1\n2\n3\n');
    expect(stream.stderr).not.toContain('Warning');
  });

  it('does not warn about a loose spelling that yargs resolves to a declared option', async () => {
    const input = '[[1,1],[2,2],[3,3]]';
    const expected = await runCli(['--input', input, '--hide-x-axis']);
    const output = await runCli(['--input', input, '--hide-X-axis']);

    expect(output.code).toBe(0);
    expect(output.stdout).toBe(expected.stdout);
    expect(output.stderr).toBe('');
  });

  it('prints concise parse errors by default and stack details with --verbose', async () => {
    const concise = await runCli([
      '--input',
      '[[1,1],[2,2],[3,3]]',
      '--options',
      '{"bad":',
    ]);

    expect(concise.code).toBe(1);
    expect(concise.stderr).toContain('Invalid --options JSON');
    expect(concise.stderr).not.toContain('Error: Invalid --options JSON');

    const verbose = await runCli([
      '--input',
      '[[1,1],[2,2],[3,3]]',
      '--options',
      '{"bad":',
      '--verbose',
    ]);

    expect(verbose.code).toBe(1);
    expect(verbose.stderr).toContain('Invalid --options JSON');
    expect(verbose.stderr).toContain('Error: Invalid --options JSON');
  });

  it('lists every simple-ascii-chart runtime method in help', async () => {
    const output = await runCli(['--help']);

    expect(output.code).toBe(0);
    expect(output.stdout).toContain('--method');
    for (const method of [
      'plot',
      'renderChart',
      'candlestick',
      'heatmap',
      'sparkline',
      'histogram',
    ]) {
      expect(output.stdout).toContain(method);
    }
  });

  it('renders structured renderChart input with options merged into the spec', async () => {
    const output = await runCli([
      '--method',
      'renderChart',
      '--input',
      JSON.stringify([
        { id: 'revenue', name: 'Revenue', data: [['Jan', 2], ['Feb', 4]], mode: 'bar' },
        { id: 'target', name: 'Target', data: [['Jan', 3], ['Feb', 3]], mode: 'line' },
      ]),
      '--options',
      JSON.stringify({
        title: 'Quarterly',
        width: 24,
        height: 8,
        xAxis: { scale: 'band' },
        legend: { position: 'bottom', series: true },
      }),
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(stripAnsi(output.stdout)).toContain('Quarterly');
    expect(stripAnsi(output.stdout)).toContain('Revenue');
  });

  it('accepts a complete object spec and gives input fields precedence', async () => {
    const output = await runCli([
      '--method',
      'renderChart',
      '--input',
      JSON.stringify({
        title: 'Input title',
        width: 20,
        height: 8,
        series: [{ id: 'cpu', data: [[1, 2], [2, 4]] }],
      }),
      '--options',
      '{"title":"Options title"}',
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(stripAnsi(output.stdout)).toContain('Input title');
    expect(stripAnsi(output.stdout)).not.toContain('Options title');
  });

  it('renders candlestick data with options mapped into its spec', async () => {
    const output = await runCli([
      '--method',
      'candlestick',
      '--input',
      '[[1,10,13,9,12],[2,12,14,10,11]]',
      '--options',
      '{"title":"OHLC","width":20,"height":8}',
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(stripAnsi(output.stdout)).toContain('OHLC');
  });

  it('renders heatmap data with levels mapped from options', async () => {
    const output = await runCli([
      '--method',
      'heatmap',
      '--input',
      '[["ok","warn"],["warn","ok"]]',
      '--options',
      JSON.stringify({
        title: 'Status',
        rows: ['api', 'worker'],
        columns: ['now', 'next'],
        levels: [
          { value: 'ok', symbol: '.', label: 'OK' },
          { value: 'warn', symbol: '!', label: 'Warning' },
        ],
        legend: true,
      }),
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(stripAnsi(output.stdout)).toContain('Status');
    expect(stripAnsi(output.stdout)).toContain('worker');
    expect(stripAnsi(output.stdout)).toContain('Warning');
  });

  it('renders sparkline values and maps sparkline options', async () => {
    const output = await runCli([
      '--method',
      'sparkline',
      '--input',
      '[1,2,null,4]',
      '--options',
      '{"symbols":{"empty":"·"}}',
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(stripAnsi(output.stdout)).toContain('·');
    expect(stripAnsi(output.stdout).trim()).toHaveLength(4);
  });

  it('emits histogram output as JSON and maps binCount', async () => {
    const output = await runCli([
      '--method',
      'histogram',
      '--input',
      '[1,1,2,2,2,4]',
      '--options',
      '{"binCount":3}',
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(JSON.parse(output.stdout)).toEqual([
      [1.5, 2],
      [2.5, 3],
      [3.5, 1],
    ]);
  });

  it('accepts null plot gaps and new plot flags', async () => {
    const output = await runCli([
      '--method',
      'plot',
      '--input',
      '[[1,1],[2,null],[3,3]]',
      '--renderer',
      'braille',
      '--interpolation',
      'linear',
      '--overflow',
      'clip',
      '--aspect-ratio',
      '2',
      '--width',
      'auto',
      '--hide-x-axis-ticks',
      '--title-color',
      'ansiBrightCyan',
      '--title',
      'Modern plot',
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(stripAnsi(output.stdout)).toContain('Modern plot');
    expect(output.stdout).toContain('\u001b[96m');
  });

  it('rejects non-plot methods in stream mode', async () => {
    const output = await runCli(['--stream', '--method', 'sparkline'], { stdin: '1\n2\n' });

    expect(output.code).toBe(1);
    expect(output.stderr).toContain('--stream is only supported with --method plot');
  });

  it('keeps deterministic static output for snapshot regression checks', async () => {
    const output = await runCli([
      '--input',
      '[[1,1],[2,4],[3,2],[4,5]]',
      '--height',
      '8',
      '--width',
      '18',
      '--title',
      'golden',
    ]);

    expect(output.code).toBe(0);
    expect(output.stderr).toBe('');
    expect(stripAnsi(output.stdout)).toMatchSnapshot();
  });

  registerCliUsageSnapshotTests(runCli);
});
