import React, { useEffect, useMemo, useRef, useState } from 'react';

type Step = 'new' | 'record' | 'recording' | 'ready' | 'processing' | 'result';

type JobStatus = 'queued' | 'processing' | 'done' | 'error';

type JobResponse = {
  job_id: string;
  status: JobStatus;
  error?: string;
};

type JobResult = {
  transcript: string;
  prontuario: string;
  whatsapp_summary: string;
  meta: {
    petName: string;
    species: string;
    weight?: string;
    tutorConsent: boolean;
  };
};

type ChatMessage = {
  id: string;
  role: 'vet' | 'assistant' | 'system';
  text: string;
  timestamp: string;
};

const API_URL = import.meta.env.VITE_API_URL || '';
const API_KEY = import.meta.env.VITE_API_KEY || '';

const formatTime = (seconds: number) => {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};

const getSupportedMimeType = () => {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac'];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
};

const nowLabel = () =>
  new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

const App: React.FC = () => {
  const [step, setStep] = useState<Step>('new');
  const [petName, setPetName] = useState('');
  const [species, setSpecies] = useState('cão');
  const [weight, setWeight] = useState('');
  const [tutorConsent, setTutorConsent] = useState(false);

  const [elapsed, setElapsed] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);

  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JobStatus>('queued');
  const [jobError, setJobError] = useState<string | null>(null);
  const [jobResult, setJobResult] = useState<JobResult | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const lastStatusRef = useRef<JobStatus | null>(null);

  const canContinue = useMemo(() => petName.trim() && tutorConsent, [petName, tutorConsent]);
  const canSend = useMemo(() => step === 'ready' && audioBlob && !isUploading, [step, audioBlob, isUploading]);
  const isRecording = step === 'recording';
  const controlsDisabled = isUploading || step === 'processing';

  const addMessage = (message: Omit<ChatMessage, 'id' | 'timestamp'>) => {
    setMessages((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        timestamp: nowLabel(),
        ...message,
      },
    ]);
  };

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, jobResult]);

  useEffect(() => {
    if (step !== 'processing' || !jobId) return;

    const interval = window.setInterval(async () => {
      try {
        const response = await fetch(`${API_URL}/v1/jobs/${jobId}`, {
          headers: {
            'X-API-Key': API_KEY,
          },
        });

        if (!response.ok) {
          throw new Error('Falha ao consultar status');
        }

        const data: JobResponse = await response.json();
        setJobStatus(data.status);
        setJobError(data.error ?? null);

        if (data.status !== lastStatusRef.current) {
          lastStatusRef.current = data.status;
        }

        if (data.status === 'done') {
          const resultResponse = await fetch(`${API_URL}/v1/jobs/${jobId}/result`, {
            headers: {
              'X-API-Key': API_KEY,
            },
          });

          if (resultResponse.ok) {
            const resultData: JobResult = await resultResponse.json();
            setJobResult(resultData);
            addMessage({ role: 'system', text: 'Prontuário pronto.' });
            setStep('result');
          }
        }

        if (data.status === 'error') {
          setJobError(data.error ?? 'Não foi possível processar. Tente novamente.');
          addMessage({ role: 'system', text: 'Não foi possível processar. Tente novamente.' });
        }
      } catch (error) {
        setJobError('Não foi possível atualizar o status.');
      }
    }, 2000);

    return () => window.clearInterval(interval);
  }, [step, jobId]);

  const startTimer = () => {
    setElapsed(0);
    timerRef.current = window.setInterval(() => {
      setElapsed((prev) => prev + 1);
    }, 1000);
  };

  const stopTimer = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const handleStartRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = getSupportedMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        setAudioBlob(blob);
        setStep('ready');
        addMessage({ role: 'vet', text: 'Gravação finalizada.' });
      };

      recorder.start();
      setStep('recording');
      setAudioBlob(null);
      addMessage({ role: 'vet', text: 'Gravação iniciada.' });
      startTimer();
    } catch (error) {
      addMessage({ role: 'system', text: 'Não foi possível acessar o microfone.' });
    }
  };

  const handleStopRecording = () => {
    recorderRef.current?.stop();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    recorderRef.current = null;
    streamRef.current = null;
    stopTimer();
  };

  const handleUpload = async () => {
    if (!audioBlob) return;

    const meta = {
      petName,
      species,
      weight: weight.trim() ? weight.trim() : undefined,
      tutorConsent,
    };

    const extension = audioBlob.type.includes('mp4') ? 'mp4' : 'webm';
    const file = new File([audioBlob], `consulta.${extension}`, { type: audioBlob.type });
    const formData = new FormData();
    formData.append('audio', file);
    formData.append('meta', JSON.stringify(meta));

    setIsUploading(true);
    setJobError(null);
    setStep('processing');
    addMessage({ role: 'vet', text: 'Áudio enviado.' });
    addMessage({ role: 'system', text: 'Processando...' });

    try {
      const response = await fetch(`${API_URL}/v1/jobs`, {
        method: 'POST',
        headers: {
          'X-API-Key': API_KEY,
        },
        body: formData,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(errorText || 'Falha no envio');
      }

      const data: JobResponse = await response.json();
      setJobId(data.job_id);
      setJobStatus(data.status);
    } catch (error) {
      setJobError('Não foi possível enviar o áudio.');
      addMessage({ role: 'system', text: 'Não foi possível enviar o áudio.' });
      setStep('ready');
    } finally {
      setIsUploading(false);
    }
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      addMessage({ role: 'system', text: 'Copiado para a área de transferência.' });
    } catch (error) {
      addMessage({ role: 'system', text: 'Não foi possível copiar.' });
    }
  };

  const handleStartConsultation = () => {
    setStep('record');
    addMessage({ role: 'system', text: 'Nova consulta iniciada.' });
  };

  const handleReset = () => {
    setStep('new');
    setPetName('');
    setSpecies('cão');
    setWeight('');
    setTutorConsent(false);
    setAudioBlob(null);
    setJobId(null);
    setJobResult(null);
    setJobError(null);
    setMessages([]);
    setElapsed(0);
  };

  return (
    <div className="app">
      <header className="app__header">
        <h1>Vet Prontuário</h1>
      </header>

      <main className="chat">
        {step === 'new' && (
          <section className="card form-card">
            <h2>Nova consulta</h2>
            <label>
              Nome do pet
              <input
                type="text"
                value={petName}
                onChange={(event) => setPetName(event.target.value)}
                placeholder="Ex: Thor"
              />
            </label>
            <label>
              Espécie
              <select value={species} onChange={(event) => setSpecies(event.target.value)}>
                <option value="cão">Cão</option>
                <option value="gato">Gato</option>
                <option value="outro">Outro</option>
              </select>
            </label>
            <label>
              Peso (opcional)
              <input
                type="text"
                value={weight}
                onChange={(event) => setWeight(event.target.value)}
                placeholder="Ex: 12 kg"
              />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={tutorConsent}
                onChange={(event) => setTutorConsent(event.target.checked)}
              />
              O tutor autorizou o uso do áudio.
            </label>
            <button className="primary" onClick={handleStartConsultation} disabled={!canContinue}>
              Continuar
            </button>
          </section>
        )}

        {messages.map((message) => (
          <div key={message.id} className={`bubble bubble--${message.role}`}>
            <p>{message.text}</p>
            <span className="timestamp">{message.timestamp}</span>
          </div>
        ))}

        {step === 'recording' && (
          <div className="bubble bubble--system">
            <p>Gravando… {formatTime(elapsed)}</p>
            <span className="timestamp">{nowLabel()}</span>
          </div>
        )}

        {jobError && step === 'processing' && (
          <div className="bubble bubble--system">
            <p>Não foi possível processar. Tente novamente.</p>
            <span className="timestamp">{nowLabel()}</span>
          </div>
        )}

        {step === 'result' && jobResult && (
          <>
            <div className="result-card result-card--assistant">
              <h3>Resumo para WhatsApp</h3>
              <p>{jobResult.whatsapp_summary}</p>
            </div>
            <div className="result-card result-card--assistant">
              <h3>Prontuário</h3>
              <pre>{jobResult.prontuario}</pre>
            </div>
            <div className="action-row">
              <button className="secondary" onClick={() => handleCopy(jobResult.whatsapp_summary)}>
                Copiar Resumo
              </button>
              <button className="secondary" onClick={() => handleCopy(jobResult.prontuario)}>
                Copiar Prontuário
              </button>
              <a
                className="primary"
                href={`https://wa.me/?text=${encodeURIComponent(jobResult.whatsapp_summary)}`}
                target="_blank"
                rel="noreferrer"
              >
                Abrir WhatsApp
              </a>
              <button className="ghost" onClick={handleReset}>
                Nova consulta
              </button>
            </div>
          </>
        )}

        <div ref={chatEndRef} />
      </main>

      <footer className="controls">
        <div className="controls__info">
          {step === 'recording' && <span>Gravando…</span>}
          {step === 'ready' && <span>Áudio pronto para envio</span>}
          {step === 'processing' && <span>Processando…</span>}
        </div>
        <div className="controls__buttons">
          {step === 'record' && (
            <button className="primary" onClick={handleStartRecording} disabled={controlsDisabled}>
              Iniciar gravação
            </button>
          )}
          {isRecording && (
            <button className="danger" onClick={handleStopRecording} disabled={controlsDisabled}>
              Parar
            </button>
          )}
          {step === 'ready' && (
            <button className="primary" onClick={handleUpload} disabled={!canSend}>
              {isUploading ? 'Enviando…' : 'Enviar'}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
};

export default App;
