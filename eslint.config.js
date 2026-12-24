import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'weiss_ai/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
